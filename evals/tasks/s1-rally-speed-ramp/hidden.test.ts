import { describe, expect, it } from 'vitest';
import {
  BASE_BALL_SPEED,
  COURT_HEIGHT,
  MAX_BALL_SPEED,
  createInitialState,
  stepGame,
  type GameState,
} from './pong';

const idleInput = { up: false, down: false };
const RAMP = 1.08;

function incomingBallState(speed: number): GameState {
  return {
    ...createInitialState(),
    status: 'playing',
    humanY: COURT_HEIGHT / 2,
    ball: {
      x: 8.4,
      y: COURT_HEIGHT / 2,
      vx: -speed,
      vy: 0,
    },
  };
}

function ballSpeed(state: GameState): number {
  return Math.hypot(state.ball.vx, state.ball.vy);
}

describe('rally speed ramp', () => {
  it('increases the ball speed by 8 percent after a paddle hit', () => {
    const next = stepGame(
      incomingBallState(BASE_BALL_SPEED),
      1 / 60,
      idleInput,
    );

    expect(next.ball.vx).toBeGreaterThan(0);
    expect(ballSpeed(next)).toBeCloseTo(BASE_BALL_SPEED * RAMP, 4);
  });

  it('compounds the ramp across consecutive paddle hits', () => {
    const first = stepGame(
      incomingBallState(BASE_BALL_SPEED),
      1 / 60,
      idleInput,
    );
    const second = stepGame(
      incomingBallState(ballSpeed(first)),
      1 / 60,
      idleInput,
    );

    expect(ballSpeed(second)).toBeCloseTo(BASE_BALL_SPEED * RAMP * RAMP, 4);
  });

  it('never ramps from below the base ball speed', () => {
    const next = stepGame(
      incomingBallState(BASE_BALL_SPEED * 0.5),
      1 / 60,
      idleInput,
    );

    expect(ballSpeed(next)).toBeCloseTo(BASE_BALL_SPEED * RAMP, 4);
  });

  it('caps the ramped speed at the maximum ball speed', () => {
    const next = stepGame(
      incomingBallState(MAX_BALL_SPEED - 1),
      1 / 60,
      idleInput,
    );

    expect(ballSpeed(next)).toBeLessThanOrEqual(MAX_BALL_SPEED + 1e-9);
    expect(ballSpeed(next)).toBeCloseTo(MAX_BALL_SPEED, 6);
  });
});
