import { describe, it, expect } from 'vitest';
import {
  CURSOR_MAX_ENDPOINT_ERROR_PX,
  SCROLL_MAX_ERROR_PX,
  clickHoldMs,
  hoverDwellMs,
  mulberry32,
  nextDriftDelayMs,
  planCursorPath,
  planIdleDrift,
  planScroll,
  planTyping,
  replayKeystrokes,
  thinkPauseMs,
  type KeyStroke,
} from '../src/auto/human.js';

function pathLength(moves: Array<{ x: number; y: number }>): number {
  let total = 0;
  for (let i = 1; i < moves.length; i++) {
    total += Math.hypot(moves[i].x - moves[i - 1].x, moves[i].y - moves[i - 1].y);
  }
  return total;
}

function maxStep(moves: Array<{ x: number; y: number }>): number {
  let m = 0;
  for (let i = 1; i < moves.length; i++) {
    m = Math.max(m, Math.hypot(moves[i].x - moves[i - 1].x, moves[i].y - moves[i - 1].y));
  }
  return m;
}

describe('cursor paths', () => {
  it('starts exactly at the current position (no teleports)', () => {
    for (const seed of [1, 7, 42, 999]) {
      const moves = planCursorPath({ x: 100, y: 200 }, { x: 640, y: 480 }, { rng: mulberry32(seed) });
      expect(moves.length).toBeGreaterThan(3);
      expect(moves[0]).toEqual({ x: 100, y: 200, t: 0 });
    }
  });

  it('lands within 5px of the target across many seeds', () => {
    for (let seed = 0; seed < 60; seed++) {
      const moves = planCursorPath({ x: 40, y: 60 }, { x: 900, y: 700 }, { rng: mulberry32(seed) });
      const end = moves[moves.length - 1];
      const err = Math.hypot(end.x - 900, end.y - 700);
      expect(err).toBeLessThanOrEqual(CURSOR_MAX_ENDPOINT_ERROR_PX + 1e-9);
    }
    expect(CURSOR_MAX_ENDPOINT_ERROR_PX).toBe(5);
  });

  it('takes small steps only (no jumps)', () => {
    for (let seed = 0; seed < 30; seed++) {
      const moves = planCursorPath({ x: 0, y: 0 }, { x: 1200, y: 800 }, { rng: mulberry32(seed) });
      expect(maxStep(moves)).toBeLessThan(60);
      // Timestamps strictly increase.
      for (let i = 1; i < moves.length; i++) expect(moves[i].t).toBeGreaterThan(moves[i - 1].t);
    }
  });

  it('travels a curved, human-length path (longer than straight line)', () => {
    const moves = planCursorPath({ x: 0, y: 0 }, { x: 500, y: 0 }, { rng: mulberry32(11) });
    expect(pathLength(moves)).toBeGreaterThan(500);
  });

  it('is deterministic under a fixed seed', () => {
    const a = planCursorPath({ x: 5, y: 5 }, { x: 400, y: 300 }, { rng: mulberry32(1234) });
    const b = planCursorPath({ x: 5, y: 5 }, { x: 400, y: 300 }, { rng: mulberry32(1234) });
    expect(a).toEqual(b);
  });

  it('uses variable cadence (timestamps strictly increasing, intervals not uniform)', () => {
    const moves = planCursorPath({ x: 0, y: 0 }, { x: 600, y: 100 }, { rng: mulberry32(2026) });
    expect(moves.length).toBeGreaterThan(5);
    for (let i = 1; i < moves.length; i++) {
      expect(moves[i].t).toBeGreaterThan(moves[i - 1].t);
    }
    // Overshoot tails move slowly; measure cadence on the approach only.
    const approach = moves.filter((m) => m.t <= moves[0].t + 2000).slice(0, 40);
    const diffs = [];
    for (let i = 1; i < approach.length; i++) diffs.push(approach[i].t - approach[i - 1].t);
    expect(new Set(diffs).size).toBeGreaterThan(1);
    // Discriminates against uniform timing (t = round(duration*i/steps),
    // whose diffs are only 15/16: ratio ~1.07, 0% off-median).
    // Observed for seed 2026: ratio 3.0, ~56% off-median.
    const sorted = [...diffs].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    expect(Math.max(...diffs) / Math.min(...diffs)).toBeGreaterThanOrEqual(1.8);
    const offMedian = diffs.filter((d) => Math.abs(d - median) / median > 0.25).length / diffs.length;
    expect(offMedian).toBeGreaterThanOrEqual(0.2);
  });

  it('produces different paths for different seeds', () => {
    const a = planCursorPath({ x: 0, y: 0 }, { x: 600, y: 100 }, { rng: mulberry32(1) });
    const b = planCursorPath({ x: 0, y: 0 }, { x: 600, y: 100 }, { rng: mulberry32(2) });
    expect(a).not.toEqual(b);
  });

  it('keeps small steps on a 900px move with exact start and close endpoint', () => {
    for (const seed of [3, 17, 99]) {
      const moves = planCursorPath({ x: 0, y: 0 }, { x: 900, y: 200 }, { rng: mulberry32(seed) });
      expect(moves[0]).toEqual({ x: 0, y: 0, t: 0 });
      expect(maxStep(moves)).toBeLessThanOrEqual(45);
      const end = moves[moves.length - 1];
      expect(Math.hypot(end.x - 900, end.y - 200)).toBeLessThanOrEqual(
        CURSOR_MAX_ENDPOINT_ERROR_PX + 1e-9,
      );
    }
  });

  it('handles zero-distance moves', () => {
    expect(planCursorPath({ x: 9, y: 9 }, { x: 9, y: 9 })).toEqual([{ x: 9, y: 9, t: 0 }]);
  });
});

describe('idle drift', () => {
  it('wanders a few pixels and stays near the start', () => {
    for (let seed = 0; seed < 20; seed++) {
      const moves = planIdleDrift({ x: 300, y: 300 }, mulberry32(seed));
      expect(moves[0]).toEqual({ x: 300, y: 300, t: 0 });
      for (const m of moves) {
        expect(Math.hypot(m.x - 300, m.y - 300)).toBeLessThanOrEqual(13);
      }
      const end = moves[moves.length - 1];
      expect(Math.hypot(end.x - 300, end.y - 300)).toBeGreaterThan(2);
    }
  });

  it('schedules drift every 3.5–9s', () => {
    for (let seed = 0; seed < 20; seed++) {
      const d = nextDriftDelayMs(mulberry32(seed));
      expect(d).toBeGreaterThanOrEqual(3500);
      expect(d).toBeLessThanOrEqual(9000);
    }
  });
});

describe('scroll plans', () => {
  it('lands within 15px of the requested distance, both directions', () => {
    for (let seed = 0; seed < 60; seed++) {
      for (const dist of [200, 800, -350, 40]) {
        const ticks = planScroll(dist, { rng: mulberry32(seed) });
        const total = ticks.reduce((s, w) => s + w.dy, 0);
        expect(Math.abs(total - dist)).toBeLessThanOrEqual(SCROLL_MAX_ERROR_PX);
      }
    }
    expect(SCROLL_MAX_ERROR_PX).toBe(15);
  });

  it('emits smooth per-tick deltas at human cadence', () => {
    const ticks = planScroll(600, { rng: mulberry32(3) });
    expect(ticks.length).toBeGreaterThan(5);
    for (const w of ticks) {
      expect(Math.abs(w.dy)).toBeGreaterThan(0);
      expect(Math.abs(w.dy)).toBeLessThan(120);
    }
    for (let i = 1; i < ticks.length; i++) {
      expect(ticks[i].t).toBeGreaterThan(ticks[i - 1].t);
      expect(ticks[i].t - ticks[i - 1].t).toBeLessThanOrEqual(300);
    }
  });

  it('returns no ticks for tiny distances', () => {
    expect(planScroll(0)).toEqual([]);
    expect(planScroll(0.5)).toEqual([]);
  });
});

describe('typing plans', () => {
  const SAMPLE = 'Hello, World! Testing 123. The quick brown fox jumps over the lazy dog.';

  it('replays to exactly the requested text (typos always corrected)', () => {
    for (let seed = 0; seed < 25; seed++) {
      const strokes = planTyping(SAMPLE, { rng: mulberry32(seed) });
      expect(replayKeystrokes(strokes)).toBe(SAMPLE);
    }
  });

  it('actually produces typos over long text', () => {
    const long = `${SAMPLE} ${SAMPLE} ${SAMPLE} ${SAMPLE}`;
    let backspaces = 0;
    for (let seed = 0; seed < 10; seed++) {
      const strokes = planTyping(long, { rng: mulberry32(seed) });
      backspaces += strokes.filter((s) => s.kind === 'backspace').length;
      expect(replayKeystrokes(strokes)).toBe(long);
    }
    expect(backspaces).toBeGreaterThan(0);
  });

  it('fast mode has no typos and tight cadence', () => {
    const strokes = planTyping(SAMPLE, { rng: mulberry32(9), mode: 'fast' });
    expect(strokes.some((s) => s.kind === 'backspace')).toBe(false);
    expect(replayKeystrokes(strokes)).toBe(SAMPLE);
    const gaps: number[] = [];
    for (let i = 1; i < strokes.length; i++) gaps.push(strokes[i].t - strokes[i - 1].t);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(22);
  });

  it('handles newlines, tabs, and trailing enter', () => {
    const strokes = planTyping('a\nb\t', { rng: mulberry32(2), pressEnter: true });
    expect(replayKeystrokes(strokes)).toBe('a\nb\t\n');
    expect(strokes[strokes.length - 1].kind).toBe('enter');
  });

  it('keeps human cadence in realistic bounds', () => {
    const strokes = planTyping(SAMPLE, { rng: mulberry32(5) });
    for (let i = 1; i < strokes.length; i++) {
      const gap = strokes[i].t - strokes[i - 1].t;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(1300);
    }
  });

  it('is deterministic under a fixed seed', () => {
    const a: KeyStroke[] = planTyping(SAMPLE, { rng: mulberry32(77) });
    const b: KeyStroke[] = planTyping(SAMPLE, { rng: mulberry32(77) });
    expect(a).toEqual(b);
  });
});

describe('pauses', () => {
  it('stays in human ranges', () => {
    for (let seed = 0; seed < 30; seed++) {
      const rng = mulberry32(seed);
      expect(thinkPauseMs(rng)).toBeGreaterThanOrEqual(250);
      expect(hoverDwellMs(rng)).toBeGreaterThanOrEqual(80);
      expect(clickHoldMs(rng)).toBeGreaterThanOrEqual(30);
      expect(clickHoldMs(rng)).toBeLessThanOrEqual(120);
    }
  });
});

describe('breaks', () => {
  it('schedules breaks every 5–15 minutes, lasting up to 1 minute', async () => {
    const { nextBreakInMs, breakDurationMs } = await import('../src/auto/human.js');
    for (let seed = 0; seed < 30; seed++) {
      const rng = mulberry32(seed);
      const gap = nextBreakInMs(rng);
      expect(gap).toBeGreaterThanOrEqual(5 * 60_000);
      expect(gap).toBeLessThanOrEqual(15 * 60_000);
      const len = breakDurationMs(rng);
      expect(len).toBeGreaterThan(0);
      expect(len).toBeLessThanOrEqual(60_000);
    }
  });
});
