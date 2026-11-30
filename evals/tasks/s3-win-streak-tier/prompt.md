# Add win-streak tiers

## Context

The profile shows the longest win streak as a raw number. We want to give that
number a friendly tier label for the player card and dashboard.

## What to change

Add an exported `getWinStreakTier(streak)` function to the player statistics
module. It returns one of the string values `Bronze`, `Silver`, `Gold` or
`Diamond`.

Boundaries:

- Less than 3 (including 0 and negative values): `Bronze`
- 3 to 4: `Silver`
- 5 to 6: `Gold`
- 7 or more: `Diamond`

Also export a `WinStreakTier` union type for those four values. Existing career
statistics must not change.

## Acceptance criteria

- `getWinStreakTier` is exported and returns only the four documented values.
- Every boundary value (2, 3, 4, 5, 6, 7) maps to the correct tier.
- Negative and zero streaks map to `Bronze`.
