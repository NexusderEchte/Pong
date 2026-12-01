# Increase the paddle rally speed ramp to 8%

## Context

The Pong engine already speeds the ball up after every paddle hit, but long
rallies feel too flat. Players want a stronger and predictable speed ramp so
that extended exchanges are rewarded.

## What to change

When the ball bounces off either paddle, the outgoing ball speed must be the
incoming ball speed multiplied by **1.08**. If the incoming speed is below the
base ball speed, the base ball speed is used as the starting point for the ramp.
The result must never exceed the maximum ball speed and must never be lower than
the base ball speed.

The bounce direction and bounce-angle behaviour must stay exactly as they are.
Serving, scoring, wall collisions, pause and win conditions must not change.

## Acceptance criteria

- A ball hitting a paddle at exactly the base ball speed leaves the paddle at
  `base * 1.08`.
- Two consecutive paddle hits compound the ramp: `base * 1.08 * 1.08`.
- A ball slower than the base speed still leaves the paddle at `base * 1.08`.
- The ramped speed is capped at the maximum ball speed.
- Existing unit tests and the `verify-pong-game` scenarios keep passing.
