# Filter the match history by mode on the profile page

## Context

The profile page lists every stored match in one table. With three match modes
(Ranked, Friendly, Tournament) the list gets noisy, so players want to narrow it
down without leaving the page.

## What to change

Add a mode filter above the match history table on the profile page.

- The control is a `<select>` whose accessible name is `Filter by mode`.
- Option values are `all`, `Ranked`, `Friendly` and `Tournament`.
- Visible option labels are `All modes`, `Ranked`, `Friendly` and `Tournament`.
- The default value is `all`.
- Selecting a mode shows only matches with that mode.
- The match-count badge in the match history card must report the filtered count,
  for example `2 matches` after filtering to two rows.
- When the selected mode has no matches, show the text
  `No matches in this mode.` instead of the table.
- Selecting `All modes` shows every match again.

The table columns, the rest of the profile page, and the empty state for a
player with no history must keep working as before.

## Acceptance criteria

- The filter is reachable by its accessible name.
- Filtering by `Ranked` and `Tournament` shows only matching rows.
- The match-count badge follows the filtered rows.
- An empty selection shows the documented empty message.
- `All modes` restores the full history.
