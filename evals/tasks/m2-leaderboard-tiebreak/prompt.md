# Tighten leaderboard tie-breaking

## Context

The global leaderboard currently breaks ties by points, then wins, then
username. Two players with the same points and wins can still be ordered in a
way that ignores how many matches they lost, which feels unfair.

## What to change

Update the leaderboard ordering to use this deterministic order:

1. Higher ranking points first.
2. More wins next.
3. **Fewer losses next** (a player with fewer losses ranks higher).
4. Username ascending as the final tie-breaker (keep the existing
   `localeCompare` behaviour).

Per-player aggregation (wins, losses, points), the returned player shape and
`isCurrentUser` must not change.

## Acceptance criteria

- When points and wins are equal, the player with fewer losses ranks higher.
- Higher points and then more wins still take precedence over losses.
- Equal points, wins and losses fall back to ascending username.
- Players with no games still produce an empty leaderboard.
