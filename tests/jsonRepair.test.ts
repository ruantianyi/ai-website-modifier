import { describe, it, expect } from 'vitest';
import { FixJsonError, parseFixJson, parseLocalFix } from '../src/ai/jsonRepair.js';
import { maybeSimplifyForTinyModel } from '../src/ai/router.js';

// Verbatim output produced by the bundled Llama-3.2-1B (live E2E, 2026-11-28).
const REAL_LLAMA_OUTPUT =
  ' Here is the CSS code:\n\n```css\n.ad-banner {\n  display: none;\n}\n```\n\n' +
  'This CSS rule hides every element with class `ad-banner`.';

describe('parseFixJson contract', () => {
  it('parses clean model JSON', () => {
    const out = parseFixJson(
      '{"css": ".ad-banner{display:none}", "explanation": "hides ads", "warnings": ["a"], "riskFlags": ["b"]}',
    );
    expect(out.css).toBe('.ad-banner{display:none}');
    expect(out.explanation).toBe('hides ads');
    expect(out.warnings).toEqual(['a']);
    expect(out.riskFlags).toEqual(['b']);
    expect(out.js).toBeUndefined();
  });

  it('keeps optional js and drops blank js', () => {
    expect(parseFixJson('{"css": "a{}", "js": "x=1"}').js).toBe('x=1');
    expect(parseFixJson('{"css": "a{}", "js": "  "}').js).toBeUndefined();
  });

  it('extracts fenced JSON with surrounding prose', () => {
    const out = parseFixJson(
      'Here you go:\n```json\n{"css": "#side{display:none}", "explanation": "x"}\n```\nDone.',
    );
    expect(out.css).toBe('#side{display:none}');
    expect(out.repairs.length).toBeGreaterThan(0);
  });

  it('repairs trailing commas', () => {
    const out = parseFixJson('{"css": "a{}", "explanation": "x",}');
    expect(out.css).toBe('a{}');
  });

  it('rejects non-JSON with FixJsonError carrying raw text', () => {
    const raw = 'just some prose, no json at all';
    try {
      parseFixJson(raw);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(FixJsonError);
      expect((err as FixJsonError).raw).toBe(raw);
    }
  });

  it('rejects JSON missing the css string', () => {
    expect(() => parseFixJson('{"explanation": "x"}')).toThrow(FixJsonError);
    expect(() => parseFixJson('{"css": 42}')).toThrow(FixJsonError);
    expect(() => parseFixJson('[1, 2]')).toThrow(FixJsonError);
  });

  it('rejects oversized css', () => {
    const big = 'x'.repeat(100_000);
    expect(() => parseFixJson(JSON.stringify({ css: big }))).toThrow(FixJsonError);
  });
});

describe('parseLocalFix tiny-model fallback', () => {
  it('prefers strict JSON when present', () => {
    const out = parseLocalFix('{"css": ".x{display:none}", "explanation": "y"}');
    expect(out.css).toBe('.x{display:none}');
    expect(out.explanation).toBe('y');
  });

  it('lifts raw fenced CSS from real tiny-model output', () => {
    const out = parseLocalFix(REAL_LLAMA_OUTPUT);
    expect(out.css).toContain('.ad-banner');
    expect(out.css).toContain('display: none');
    expect(out.repairs.join(' ')).toMatch(/raw CSS/);
  });

  it('lifts bare CSS rules without fences', () => {
    const out = parseLocalFix('Here:\n#side { display: none; }\nbye');
    expect(out.css).toBe('#side {display: none;}');
  });

  it('still throws FixJsonError on prose without CSS', () => {
    expect(() => parseLocalFix('I am not sure how to hide it, sorry.')).toThrow(FixJsonError);
  });
});

describe('maybeSimplifyForTinyModel', () => {
  it('relaxes the prompt for quality<=2 catalog models', () => {
    const out = maybeSimplifyForTinyModel('SYSTEM', 'Xenova/Llama-3.2-1B-Instruct');
    expect(out.startsWith('SYSTEM')).toBe(true);
    expect(out).toMatch(/output ONLY the raw CSS/);
  });

  it('leaves larger models, unknown ids, and unset ids untouched', () => {
    expect(maybeSimplifyForTinyModel('S', 'chrome-nano')).toBe('S');
    expect(maybeSimplifyForTinyModel('S', 'nope-unknown')).toBe('S');
    expect(maybeSimplifyForTinyModel('S')).toBe('S');
  });
});
