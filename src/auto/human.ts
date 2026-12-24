/**
 * AI Website Modifier — anonymous auto-browse: human-motion engine.
 *
 * Pure, seeded, dependency-free planners that turn automation intents into
 * human-shaped input timelines. The driver (`driver.ts`) replays these
 * through trusted `chrome.debugger` input, which websites cannot
 * distinguish from a real mouse/keyboard (isTrusted events, real timing).
 *
 * Guarantees (all covered by tests/auto-human.test.ts):
 *  - NO TELEPORTS: every cursor path starts exactly at the current
 *    position; consecutive points stay within small steps.
 *  - VARIABLE CADENCE: step timestamps are strictly increasing but never
 *    evenly spaced (per-step intervals sampled at random, then normalized).
 *  - Cursor endpoint inaccuracy: uniform disc, radius <= 5px.
 *  - Scroll total inaccuracy: |actual - requested| <= 15px.
 *  - Typing carries human rhythm (bursts, word pauses, think pauses) and
 *    occasional typos that are always noticed and corrected, so the final
 *    text is exactly the requested text.
 *  - Idle drift keeps the cursor alive: small wanders every few seconds.
 *
 * All randomness flows through an injectable RNG so plans are
 * deterministic under a fixed seed (reproducible tests + demos).
 */

export interface Point {
  x: number;
  y: number;
}

export interface MouseMove extends Point {
  /** ms offset from the action start. */
  t: number;
}

export interface WheelTick {
  dx: number;
  dy: number;
  /** ms offset from the action start. */
  t: number;
}

export type KeyStroke =
  | { kind: 'char'; char: string; t: number }
  | { kind: 'backspace'; t: number }
  | { kind: 'enter'; t: number }
  | { kind: 'tab'; t: number };

export type Rng = () => number;

/** Max cursor endpoint error, px. */
export const CURSOR_MAX_ENDPOINT_ERROR_PX = 5;
/** Max scroll total error, px. */
export const SCROLL_MAX_ERROR_PX = 15;
/** Probability of a typo per typed character. */
export const TYPO_RATE = 0.035;
/** Idle drift cadence bounds, ms. */
export const IDLE_DRIFT_MIN_MS = 3500;
export const IDLE_DRIFT_MAX_MS = 9000;

/* ------------------------------------------------------------------ */
/* RNG                                                                  */
/* ------------------------------------------------------------------ */

/** Deterministic PRNG (mulberry32). Same seed => identical plans. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random seed from crypto (falls back to time + Math.random). */
export function randomSeed(): number {
  try {
    const cryptoObj = globalThis.crypto as unknown as
      | { getRandomValues?: (a: Uint32Array) => Uint32Array }
      | undefined;
    if (cryptoObj?.getRandomValues) {
      return cryptoObj.getRandomValues(new Uint32Array(1))[0] >>> 0;
    }
  } catch {
    /* fall through */
  }
  return ((Date.now() % 4294967296) ^ Math.floor(Math.random() * 4294967296)) >>> 0;
}

function uniform(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng();
}

function uniformInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

/** Approximately normal (mean 0, sd 1) via Irwin–Hall. */
function normal(rng: Rng): number {
  let s = 0;
  for (let i = 0; i < 6; i++) s += rng();
  return (s - 3) * Math.SQRT2;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/* ------------------------------------------------------------------ */
/* Cursor paths                                                         */
/* ------------------------------------------------------------------ */

export interface CursorPlanOptions {
  rng?: Rng;
  /** 0..1 extra curvature. Default 1. */
  curve?: number;
  /** Probability of an overshoot-and-correct. Default 0.12. */
  overshootChance?: number;
}

const smoothstep = (t: number): number => t * t * (3 - 2 * t);

function bezier(p0: Point, p1: Point, p2: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** Cubic bezier through two control points (mid-course correction shape). */
function bezierCubic(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/**
 * Plan a human cursor move. First point equals `from` exactly (no
 * teleport); the endpoint lands within CURSOR_MAX_ENDPOINT_ERROR_PX of
 * `to`. Cubic path (two independent bends = mid-course correction),
 * warped easing, variable cadence, speed-scaled hand tremor, an occasional
 * mid-move dwell, and a rare overshoot.
 */
export function planCursorPath(from: Point, to: Point, options: CursorPlanOptions = {}): MouseMove[] {
  const rng = options.rng ?? Math.random;
  const curve = options.curve ?? 1;
  const overshootChance = options.overshootChance ?? 0.12;

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.5) return [{ x: from.x, y: from.y, t: 0 }];

  // Endpoint error: uniform disc, radius <= 5px (sometimes ~exact).
  const errAngle = rng() * Math.PI * 2;
  const errRadius = CURSOR_MAX_ENDPOINT_ERROR_PX * Math.sqrt(rng());
  const target: Point = {
    x: to.x + Math.cos(errAngle) * errRadius,
    y: to.y + Math.sin(errAngle) * errRadius,
  };

  // Duration scales sub-linearly (Fitts-like) with noise.
  const duration = clamp(dist * 0.9 + 120, 150, 1400) * uniform(rng, 0.8, 1.25);

  // Two control points at 1/3 and 2/3 with INDEPENDENT perpendicular bends
  // (the hand corrects course mid-move instead of committing to one arc).
  // Magnitudes keep a floor so the path always bows visibly: the endpoint
  // may land up to 5px short, and the curve excess must still cover that.
  const nx = dist > 0 ? -dy / dist : 0;
  const ny = dist > 0 ? dx / dist : 0;
  let bend1 = (rng() < 0.5 ? -1 : 1) * dist * 0.15 * curve * uniform(rng, 0.5, 1);
  let bend2 = (rng() < 0.5 ? -1 : 1) * dist * 0.15 * curve * uniform(rng, 0.5, 1);
  // Minimum total bow: flat draws (near-zero or cancelling bends) would let
  // the polyline dip under the straight-line length when the endpoint error
  // lands short, so top up the flatter bend, keeping its sign.
  const minTotalBow = dist * 0.24 * curve;
  if (Math.abs(bend1) + Math.abs(bend2) < minTotalBow) {
    if (Math.abs(bend1) >= Math.abs(bend2)) {
      bend2 = (bend2 < 0 ? -1 : 1) * (minTotalBow - Math.abs(bend1));
    } else {
      bend1 = (bend1 < 0 ? -1 : 1) * (minTotalBow - Math.abs(bend2));
    }
  }
  const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
  const c1: Point = {
    x: lerp(from.x, target.x, 1 / 3) + nx * bend1,
    y: lerp(from.y, target.y, 1 / 3) + ny * bend1,
  };
  const c2: Point = {
    x: lerp(from.x, target.x, 2 / 3) + nx * bend2,
    y: lerp(from.y, target.y, 2 / 3) + ny * bend2,
  };

  // Slightly randomized easing warp (no two moves share a velocity curve).
  const expo = uniform(rng, 0.85, 1.15);

  const steps = Math.max(4, Math.ceil(duration / 16));
  const tremorPhase1 = rng() * Math.PI * 2;
  const tremorPhase2 = rng() * Math.PI * 2;

  // Base cubic positions (no tremor yet) so tremor can scale with speed.
  const base: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    base.push(bezierCubic(from, c1, c2, target, smoothstep(Math.pow(u, expo))));
  }
  let maxHop = 0;
  const hops: number[] = [0];
  for (let i = 1; i <= steps; i++) {
    const hop = Math.hypot(base[i].x - base[i - 1].x, base[i].y - base[i - 1].y);
    hops.push(hop);
    if (hop > maxHop) maxHop = hop;
  }

  // Non-uniform timing: per-step intervals sampled at random, then scaled
  // so the final timestamp lands exactly on round(duration). Clamped to
  // stay strictly increasing integers.
  const final = Math.round(duration);
  const rawDts: number[] = [];
  let rawSum = 0;
  for (let i = 0; i < steps; i++) {
    const dt = (duration / steps) * uniform(rng, 0.55, 1.65);
    rawDts.push(dt);
    rawSum += dt;
  }
  const scale = rawSum > 0 ? duration / rawSum : 1;
  const times: number[] = [0];
  let acc = 0;
  for (let i = 0; i < steps; i++) {
    acc += rawDts[i] * scale;
    // Leave room so every later step can still be at least +1ms.
    const cap = final - (steps - 1 - i);
    times.push(i === steps - 1 ? final : Math.min(Math.round(acc), cap));
  }
  for (let i = 1; i <= steps; i++) {
    if (times[i] <= times[i - 1]) times[i] = Math.min(times[i - 1] + 1, final);
  }
  times[steps] = final;
  // The pinned final must stay strictly after its predecessor.
  for (let i = steps - 1; i >= 1 && times[i] >= times[i + 1]; i--) {
    times[i] = times[i + 1] - 1;
  }

  const moves: MouseMove[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = base[i];
    // Hand tremor scaled by instantaneous speed: fastest mid-move carries
    // up to ~1.2px; near the ends it fades to ~0.
    const envelope = Math.sin((Math.PI * i) / steps);
    const speedFactor = maxHop > 0 ? hops[i] / maxHop : 0;
    const amp = 1.2 * envelope * (0.25 + 0.75 * speedFactor);
    const tremor =
      (0.65 * Math.sin(i * 1.7 + tremorPhase1) + 0.35 * Math.sin(i * 2.9 + tremorPhase2)) * amp;
    const jitterX = (rng() - 0.5) * 0.5 * envelope;
    const jitterY = (rng() - 0.5) * 0.5 * envelope;
    moves.push({
      x: i === 0 ? from.x : p.x + nx * tremor + jitterX,
      y: i === 0 ? from.y : p.y + ny * tremor + jitterY,
      t: times[i],
    });
  }
  // Pin the endpoint exactly to the (already inaccurate) target.
  moves[moves.length - 1] = { x: target.x, y: target.y, t: final };

  // Occasional mid-move dwell: hesitate, then continue (timestamps jump).
  if (rng() < 0.08 && dist > 200 && moves.length > 4) {
    const k = uniformInt(rng, Math.floor(steps * 0.3), Math.max(Math.floor(steps * 0.3), Math.ceil(steps * 0.7)));
    const pauseMs = uniformInt(rng, 50, 170);
    const idx = Math.min(k, moves.length - 2);
    moves.splice(idx + 1, 0, {
      x: moves[idx].x + (rng() - 0.5) * 0.8,
      y: moves[idx].y + (rng() - 0.5) * 0.8,
      t: moves[idx].t + pauseMs,
    });
    for (let i = idx + 2; i < moves.length; i++) moves[i] = { ...moves[i], t: moves[i].t + pauseMs };
  }

  // Occasional overshoot: glide past, pause, glide back.
  if (rng() < overshootChance && dist > 60) {
    const over = uniform(rng, 3, 8);
    const ux = dist > 0 ? dx / dist : 0;
    const uy = dist > 0 ? dy / dist : 0;
    let t = moves[moves.length - 1].t;
    const out = { x: target.x + ux * over, y: target.y + uy * over };
    t += uniformInt(rng, 40, 90);
    moves.push({ ...out, t });
    t += uniformInt(rng, 60, 160); // notice + correct
    const backSteps = 3;
    for (let i = 1; i <= backSteps; i++) {
      const k = i / backSteps;
      t += Math.round(uniform(rng, 12, 24));
      moves.push({
        x: out.x + (target.x - out.x) * smoothstep(k),
        y: out.y + (target.y - out.y) * smoothstep(k),
        t,
      });
    }
  }
  return moves;
}

/** Small idle wander so the cursor never sits frozen (3–12px, 300–700ms). */
export function planIdleDrift(from: Point, rng: Rng = Math.random): MouseMove[] {
  const angle = rng() * Math.PI * 2;
  const length = uniform(rng, 3, 12);
  const mid: Point = {
    x: from.x + Math.cos(angle) * length * uniform(rng, 0.4, 0.6),
    y: from.y + Math.sin(angle) * length * uniform(rng, 0.4, 0.6),
  };
  const end: Point = { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
  const duration = uniform(rng, 300, 700);
  const steps = uniformInt(rng, 4, 8);
  const moves: MouseMove[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = smoothstep(i / steps);
    const p = bezier(from, mid, end, t);
    moves.push({ x: i === 0 ? from.x : p.x, y: i === 0 ? from.y : p.y, t: Math.round((duration * i) / steps) });
  }
  return moves;
}

/** Next idle-drift delay, ms. */
export function nextDriftDelayMs(rng: Rng = Math.random): number {
  return Math.round(uniform(rng, IDLE_DRIFT_MIN_MS, IDLE_DRIFT_MAX_MS));
}

/* ------------------------------------------------------------------ */
/* Scrolling                                                            */
/* ------------------------------------------------------------------ */

export interface ScrollPlanOptions {
  rng?: Rng;
  /** Chance of a mid-scroll pause. Default 0.2. */
  pauseChance?: number;
  /** Chance of a small backtrack. Default 0.08. */
  backtrackChance?: number;
}

/**
 * Plan a human wheel scroll. Total travels requested ± 15px with
 * ramp/decay pacing, per-tick noise, pauses, and rare backtracks.
 * Positive distance scrolls down, negative scrolls up.
 */
export function planScroll(distancePx: number, options: ScrollPlanOptions = {}): WheelTick[] {
  const rng = options.rng ?? Math.random;
  const pauseChance = options.pauseChance ?? 0.2;
  const backtrackChance = options.backtrackChance ?? 0.08;
  if (Math.abs(distancePx) < 1) return [];

  const dir = Math.sign(distancePx);
  const total = distancePx + uniform(rng, -SCROLL_MAX_ERROR_PX, SCROLL_MAX_ERROR_PX);
  const magnitude = Math.abs(total);
  if (magnitude < 1) return [];

  // Tick count scales with distance; each tick 8–16ms apart (~60–120Hz).
  const ticks = clamp(Math.round(magnitude / uniform(rng, 18, 34)), 3, 120);
  const out: WheelTick[] = [];
  let t = 0;
  let remaining = magnitude;
  const pauseAt = rng() < pauseChance ? uniformInt(rng, 1, Math.max(1, ticks - 2)) : -1;
  for (let i = 0; i < ticks; i++) {
    const isLast = i === ticks - 1;
    let delta: number;
    if (isLast) {
      delta = Math.max(0, Math.round(remaining));
    } else {
      // Trapezoid envelope: ramp up, cruise with noise, ease out.
      const phase = i / ticks;
      const envelope = Math.min(1, phase * 4) * (phase > 0.75 ? 1 - (phase - 0.75) * 3 : 1);
      const base = (magnitude / ticks) * (0.5 + envelope);
      delta = Math.max(1, Math.round(base * uniform(rng, 0.6, 1.5)));
      // Never overshoot: cap at the remaining distance (zero ticks are
      // filtered below, keeping the final total exact).
      delta = Math.min(delta, Math.max(0, Math.floor(remaining)));
    }
    remaining -= delta;
    out.push({ dx: 0, dy: dir * delta, t });
    t += uniformInt(rng, 8, 16);
    if (i === pauseAt) t += uniformInt(rng, 80, 260);
  }

  // Rare small backtrack (overshot, scrolling back a touch), then a
  // re-approach so the FINAL position stays within the error budget.
  if (rng() < backtrackChance && magnitude > 60) {
    t += uniformInt(rng, 120, 300);
    const backMag = uniformInt(rng, 10, 30);
    const backTicks = uniformInt(rng, 2, 4);
    let backCovered = 0;
    for (let i = 0; i < backTicks; i++) {
      const last = i === backTicks - 1;
      const d = last ? backMag - backCovered : Math.round(backMag / backTicks);
      backCovered += d;
      out.push({ dx: 0, dy: -dir * d, t });
      t += uniformInt(rng, 10, 20);
    }
    t += uniformInt(rng, 90, 220);
    const fwdTicks = uniformInt(rng, 2, 4);
    let fwdCovered = 0;
    for (let i = 0; i < fwdTicks; i++) {
      const last = i === fwdTicks - 1;
      const d = last ? backMag - fwdCovered : Math.round(backMag / fwdTicks);
      fwdCovered += d;
      out.push({ dx: 0, dy: dir * d, t });
      t += uniformInt(rng, 10, 20);
    }
  }
  return out.filter((w) => w.dy !== 0 || w.dx !== 0);
}

/* ------------------------------------------------------------------ */
/* Typing                                                               */
/* ------------------------------------------------------------------ */

// QWERTY adjacency for believable typos.
const ADJACENT_KEYS: Record<string, string> = {
  a: 'sqwz', b: 'vghn', c: 'xdfv', d: 'serfcx', e: 'wsdr', f: 'drtgvc',
  g: 'ftyhbv', h: 'gyujbn', i: 'ujko', j: 'huiknm', k: 'jiolm', l: 'kop',
  m: 'njk', n: 'bhjm', o: 'iklp', p: 'ol', q: 'wa', r: 'etdf',
  s: 'awedxz', t: 'ryfg', u: 'yhji', v: 'cfgb', w: 'qase', x: 'zsdc',
  y: 'tghu', z: 'asx', ' ': ' ',
  '1': '2q', '2': '13qw', '3': '24we', '4': '35er', '5': '46rt',
  '6': '57ty', '7': '68yu', '8': '79ui', '9': '80op', '0': '9p',
  '.': ',/', ',': 'm.', '/': './', '-': '_=', '=': '-',
  "'": ';l', '`': '1',
};

function typoFor(char: string, rng: Rng): string {
  const lower = char.toLowerCase();
  const neighbors = ADJACENT_KEYS[lower];
  if (!neighbors) return char; // unknown key: harmless flicker, replay stays exact
  const pick = neighbors[Math.floor(rng() * neighbors.length)];
  return char >= 'A' && char <= 'Z' ? pick.toUpperCase() : pick;
}

export type TypingMode = 'human' | 'fast';

export interface TypingPlanOptions {
  rng?: Rng;
  /** 'human' (default): rhythm + typos. 'fast': 8–22ms/char, no typos. */
  mode?: TypingMode;
  /** Typo probability per char (human mode). Default TYPO_RATE. */
  typoRate?: number;
  /** Emit a final Enter keystroke. Default false. */
  pressEnter?: boolean;
}

/**
 * Plan keystrokes for `text`. Human mode: lognormal-ish cadence, longer
 * pauses after spaces/punctuation, rare think pauses, and typos that are
 * always backspaced and retyped — replaying the plan yields `text` exactly.
 */
export function planTyping(text: string, options: TypingPlanOptions = {}): KeyStroke[] {
  const rng = options.rng ?? Math.random;
  const mode = options.mode ?? 'human';
  const typoRate = options.typoRate ?? TYPO_RATE;
  const out: KeyStroke[] = [];
  let t = 0;

  const stepDelay = (char: string, prev: string): number => {
    if (mode === 'fast') return uniformInt(rng, 8, 22);
    // Lognormal-ish base cadence centered ~65ms.
    let delay = Math.exp(3.9 + 0.45 * normal(rng));
    if (prev === ' ') delay += uniform(rng, 40, 140); // word boundary
    if (/[.,!?;:)]/.test(char)) delay += uniform(rng, 80, 260); // punctuation
    if (char === '\n') delay += uniform(rng, 150, 400);
    if (rng() < 0.03) delay += uniform(rng, 300, 900); // think pause
    return Math.round(clamp(delay, 25, 1200));
  };

  const chars = [...text];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char === '\n') {
      t += stepDelay(char, chars[i - 1] ?? '');
      out.push({ kind: 'enter', t });
      continue;
    }
    if (char === '\t') {
      t += stepDelay(char, chars[i - 1] ?? '');
      out.push({ kind: 'tab', t });
      continue;
    }
    const makeTypo = mode === 'human' && rng() < typoRate && /[a-zA-Z0-9.,/\-='`]/.test(char);
    if (makeTypo) {
      t += stepDelay(char, chars[i - 1] ?? '');
      out.push({ kind: 'char', char: typoFor(char, rng), t });
      t += uniformInt(rng, 120, 420); // notice delay
      out.push({ kind: 'backspace', t });
      // Doubled-space typo needs one backspace; doubled chars need one too
      // (single wrong char was typed in every branch above).
      t += uniformInt(rng, 40, 120);
    }
    t += makeTypo ? uniformInt(rng, 30, 110) : stepDelay(char, chars[i - 1] ?? '');
    out.push({ kind: 'char', char, t });
  }
  if (options.pressEnter) {
    t += uniformInt(rng, 120, 400);
    out.push({ kind: 'enter', t });
  }
  return out;
}

/** Replay keystrokes to plain text (applies backspaces). Used by tests. */
export function replayKeystrokes(strokes: KeyStroke[]): string {
  let out = '';
  for (const s of strokes) {
    if (s.kind === 'char') out += s.char;
    else if (s.kind === 'backspace') out = out.slice(0, -1);
    else if (s.kind === 'enter') out += '\n';
    else if (s.kind === 'tab') out += '\t';
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Pauses                                                               */
/* ------------------------------------------------------------------ */

/** Human "think" gap between actions (250–1400ms, sometimes a 2–4s read). */
export function thinkPauseMs(rng: Rng = Math.random): number {
  if (rng() < 0.12) return Math.round(uniform(rng, 2000, 4000));
  return Math.round(uniform(rng, 250, 1400));
}

/** Hover dwell before clicking (80–400ms, longer on important targets). */
export function hoverDwellMs(rng: Rng = Math.random): number {
  if (rng() < 0.15) return Math.round(uniform(rng, 500, 1100));
  return Math.round(uniform(rng, 80, 400));
}

/** Mouse button hold time (30–120ms). */
export function clickHoldMs(rng: Rng = Math.random): number {
  return Math.round(uniform(rng, 30, 120));
}

/* ------------------------------------------------------------------ */
/* Breaks                                                               */
/* ------------------------------------------------------------------ */

/** Time until the next human-like break: random 5–15 minutes. */
export function nextBreakInMs(rng: Rng = Math.random): number {
  return Math.round(uniform(rng, 5 * 60_000, 15 * 60_000));
}

/** Break length: random, up to 1 minute. */
export function breakDurationMs(rng: Rng = Math.random): number {
  if (rng() < 0.2) return Math.round(uniform(rng, 45_000, 60_000));
  return Math.round(uniform(rng, 12_000, 40_000));
}
