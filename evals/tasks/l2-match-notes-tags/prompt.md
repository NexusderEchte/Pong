# Add match notes and tags

## Context

Players can review their results, but there is no place to write down why a
match went well or to tag a memorable game. Add per-match notes and tags and
show them in the history.

## What to change

### Database

Add two columns to the stored game records through a new Supabase migration:

- `notes text not null default ''`, limited to 280 characters.
- `tags text[] not null default '{}'`, limited to 5 tags, each 1 to 20
  characters.

Add database checks for those limits. RLS policies and ownership rules must stay
unchanged.

### Validation helper

Export `normalizeTags(input)` from the validation module. It accepts a
comma-separated string, a string array, or `null`/`undefined`, and returns the
normalised tags:

- split comma-separated input,
- trim each value,
- drop empty values,
- remove duplicates case-insensitively, keeping the first spelling,
- drop values longer than 20 characters,
- keep at most 5 tags.

### Data layer

- `MatchRecord` exposes `notes` (trimmed string) and `tags` (normalised string
  array).
- `toMatchRecord` maps and normalises both fields.
- `fetchMatchHistory` loads the new columns.

### UI

- The profile match history shows a `Notes` column with the stored note and
  renders each tag as a visible badge.
- The game page offers two labelled inputs: `Match notes` and
  `Tags (comma separated)`.

## Acceptance criteria

- `normalizeTags` applies every documented rule.
- Stored notes are trimmed and tags are normalised on the match record.
- The profile history shows notes and tags.
- The game page exposes both input labels.
- The migration adds the columns and constraints without weakening RLS.
