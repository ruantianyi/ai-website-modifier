import { describe, it, expect } from 'vitest';
import {
  FixJsonError,
  firstBalancedObject,
  parseFixJson,
  parseLocalFix,
} from '../src/ai/jsonRepair.js';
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

  it('rejects empty css so the raw-CSS fallback can run', () => {
    expect(() => parseFixJson('{"css": "  ", "explanation": "x"}')).toThrow(/empty "css"/);
    // ...but recovers trailing raw rules via parseLocalFix.
    const out = parseLocalFix('{"css": "", "explanation": "1-3 sentences"}\n.ad-banner{display:none}');
    expect(out.css).toBe('.ad-banner {display:none}');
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

describe('valid JSON object with trailing junk (live relay 2026-11-30)', () => {
  const OBJ = '{"css": ".ad-banner{display:none}", "explanation": "hides the ad banner"}';

  it('parses a valid object followed by trailing prose', () => {
    const out = parseFixJson(`${OBJ}\nHope this helps!`);
    expect(out.css).toBe('.ad-banner{display:none}');
  });

  it('keeps the first of two concatenated objects (model echo)', () => {
    const out = parseFixJson(`${OBJ}\n${OBJ}`);
    expect(out.css).toBe('.ad-banner{display:none}');
    expect(out.repairs.join(' ')).toMatch(/trailing content/);
  });

  it('drops trailing prose containing braces', () => {
    const out = parseFixJson(`${OBJ}\nNote: use {display:none} style rules.`);
    expect(out.css).toBe('.ad-banner{display:none}');
  });

  it('handles fenced JSON plus a trailing echo fence', () => {
    const out = parseFixJson(`\`\`\`json\n${OBJ}\n\`\`\`\n${OBJ}`);
    expect(out.css).toBe('.ad-banner{display:none}');
  });

  it('repairs string escapes inside a truncated object with trailing junk', () => {
    const raw =
      '{"css": ".ad-banner {\n  display: none;\n}", "explanation": "x"}\nSome trailing {junk}';
    const out = parseFixJson(raw);
    expect(out.css).toContain('.ad-banner');
    expect(out.css).toContain('display: none');
    expect(out.repairs.join(' ')).toMatch(/trailing content/);
    expect(out.repairs.join(' ')).toMatch(/escaped control characters/);
  });

  it('swaps prose css for trailing raw rules (relay run12 shape)', () => {
    const raw =
      '{"css": "Here is the CSS for the change", "explanation": "1-3 sentences"}\n.ad-banner{display:none}';
    const out = parseLocalFix(raw);
    expect(out.css).toBe('.ad-banner {display:none}');
    expect(out.explanation).toBe('1-3 sentences');
    expect(out.repairs.join(' ')).toMatch(/no rules; used raw CSS/);
  });

  it('throws on rule-less css with no raw fallback (no dead-css fallthrough)', () => {
    expect(() => parseLocalFix('{"css": "see above", "explanation": "x"}')).toThrow(
      /holds no CSS rules/,
    );
  });

  it('leaves rule-bearing css alone', () => {
    const out = parseLocalFix('{"css": ".x{color:red}", "explanation": "y"} trailing prose');
    expect(out.css).toBe('.x{color:red}');
    expect(out.repairs.join(' ')).not.toMatch(/no rules/);
  });

  it('parseLocalFix accepts the same shape on the local path', () => {
    const out = parseLocalFix(`${OBJ}\n${OBJ}`);
    expect(out.css).toBe('.ad-banner{display:none}');
  });

  it('firstBalancedObject is string-aware (CSS braces inside values)', () => {
    const withCss = '{"css": ".a{color:red} .b{margin:0}"} trailing {junk}';
    expect(firstBalancedObject(withCss)).toBe('{"css": ".a{color:red} .b{margin:0}"}');
    expect(firstBalancedObject('no braces here')).toBeNull();
    expect(firstBalancedObject('{"unclosed": true')).toBeNull();
  });

  it('still throws when nothing balances', () => {
    expect(() => parseFixJson('just prose, no json')).toThrow(FixJsonError);
  });

  it('rejects JS statements shaped like rules (relay run24)', () => {
    // Nothing CSS-like: must throw rather than ship the JS as a "rule".
    expect(() =>
      parseLocalFix(
        'if (adBanner.style.display === \'block\') { alert("Error: Ad Banner was already hidden."); }',
      ),
    ).toThrow(FixJsonError);
  });

  it('rejects JSON action-plan objects shaped like rules (relay run23)', () => {
    expect(() =>
      parseLocalFix('[ { "action": "hide_ad_banner", "request": "hide it"; } ]'),
    ).toThrow(FixJsonError);
  });

  it('still lifts real rules next to JS/JSON noise', () => {
    const out = parseLocalFix(
      'if (x) { alert("a:b"); }\n[ { "action": "z"; } ]\n.ad-banner{display:none}',
    );
    expect(out.css).toBe('.ad-banner {display:none}');
  });

  it('parses prime tail + verbatim primed completion (node 0.01, 2026-11-30)', () => {
    const primeTail = '```css\n.ad-banner {\n  display:';
    const output =
      ' none;\n}\n```\n\n### Step 2: Remove the Ad Banner\n\nTo remove the ad banner, set display to none.\n';
    const out = parseLocalFix(primeTail + output);
    expect(out.css).toContain('.ad-banner');
    expect(out.css).toContain('display');
    expect(out.css).toContain('none');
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
