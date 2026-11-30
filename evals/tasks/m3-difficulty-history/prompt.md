# Persist and show opponent difficulty in match history

## Context

Every match currently records an opponent name, score and mode, but not the
opponent difficulty. Players want to know whether a result was earned against an
easy, normal or hard opponent.

## What to change

### Database

Add a `difficulty` column to the stored game records through a new Supabase
migration. The allowed values are `Easy`, `Normal` and `Hard`, the default is
`Normal`, and a database check constraint must reject other values. Existing RLS
policies and ownership rules must remain unchanged.

### Data layer

- `MatchRecord` exposes a `difficulty` field with the same three allowed values.
- `toMatchRecord` maps the stored value and normalises any unknown value to
  `Normal`.
- `fetchMatchHistory` loads the new column.

### UI

- The profile match history table gets a column labelled `Difficulty` that shows
  the stored value.
- The game page offers a labelled select with accessible name
  `Opponent difficulty`, values `Easy`, `Normal` and `Hard`, defaulting to
  `Normal`. The chosen value must be included when a finished result is saved.

## Acceptance criteria

- A stored `Hard` match is exposed as `Hard`; an unknown value becomes `Normal`.
- The profile history shows the `Difficulty` column and the stored values.
- The game page exposes the `Opponent difficulty` select.
- The migration adds the column with the documented default and check
  constraint, without weakening RLS.
