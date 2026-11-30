# Add a head-to-head statistics helper

## Context

Players can see their overall career statistics, but they cannot see how they
perform against one specific rival. Add a small head-to-head summary that other
screens can reuse.

## What to change

Add an exported `deriveHeadToHead(rows, opponent)` function to the player
statistics module. It receives the same match rows used by the career statistics
plus an opponent name, and returns:

```ts
{
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  pointsFor: number;
  pointsAgainst: number;
}
```

Rules:

- Only rows whose `opponent` matches the requested opponent exactly are counted.
- A match is a win when the player's score is at least the winning score;
  otherwise it is a loss.
- `winRate` is `Math.round((wins / matches) * 100)`, or `0` when there are no
  matches.
- `pointsFor` is the sum of the player's scores; `pointsAgainst` is the sum of
  the opponent scores in those rows.
- With no matching rows, return all-zero values.

The statistics query must also load the `opponent` column so the helper can use
it. Career statistics must keep their current behaviour.

## Acceptance criteria

- `deriveHeadToHead` is exported with the shape above.
- Mixed opponents are filtered out correctly and all six fields are accurate.
- An empty result returns zeros, with no `NaN` or division by zero.
