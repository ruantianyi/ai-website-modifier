import { describe, expect, it } from 'vitest';
import { buildVisionPrompt, parseVisionResult, sortCandidatesForVision } from '../src/ai/adVision';

describe('buildVisionPrompt', () => {
  it('asks for ONLY JSON', () => {
    const p = buildVisionPrompt([{ selector: '.ad-banner' }]);
    expect(p).toContain('ONLY JSON');
  });

  it('includes each candidate selector', () => {
    const p = buildVisionPrompt([{ selector: '#popup-offer' }, { selector: '.sponsored-box' }]);
    expect(p).toContain('#popup-offer');
    expect(p).toContain('.sponsored-box');
  });

  it('includes the ads array shape', () => {
    expect(buildVisionPrompt([])).toContain('"ads"');
  });

  it('lists the never-touch rules', () => {
    const p = buildVisionPrompt([]);
    expect(p.toLowerCase()).toContain('navigation');
    expect(p.toLowerCase()).toContain('login');
  });

  it('mentions the confidence scale', () => {
    expect(buildVisionPrompt([])).toContain('confidence');
  });

  it('includes candidate text snippets when provided', () => {
    const p = buildVisionPrompt([{ selector: '.x', text: 'Buy now cheap' }]);
    expect(p).toContain('Buy now cheap');
  });

  it('mentions the tile count for multi-tile sweeps', () => {
    const p = buildVisionPrompt([{ selector: '.a' }], 3);
    expect(p).toContain('3 screen tiles');
    expect(buildVisionPrompt([{ selector: '.a' }], 1)).not.toContain('screen tiles');
  });

  it('annotates candidates with screens-below-the-top distance', () => {
    const p = buildVisionPrompt([{ selector: '.far', screenDistance: 2.345 }]);
    expect(p).toContain('.far');
    expect(p).toContain('2.3 screens below the top');
    expect(buildVisionPrompt([{ selector: '.plain' }])).not.toContain('screens below the top');
  });
});

describe('sortCandidatesForVision', () => {
  it('ranks current-screen fixed big elements before far small ones', () => {
    const out = sortCandidatesForVision([
      { selector: '.far-small', screenDistance: 5, height: 40 },
      { selector: '.unknown' },
      { selector: '.hero-fixed', screenDistance: 0, fixed: true, height: 200 },
      { selector: '.near', screenDistance: 1, height: 50 },
    ]);
    expect(out.map((c) => c.selector)).toEqual([
      '.hero-fixed',
      '.near',
      '.far-small',
      '.unknown',
    ]);
  });

  it('does not mutate the input array', () => {
    const items = [
      { selector: '.b', screenDistance: 9 },
      { selector: '.a', screenDistance: 0 },
    ];
    const out = sortCandidatesForVision(items);
    expect(out.map((c) => c.selector)).toEqual(['.a', '.b']);
    expect(items.map((c) => c.selector)).toEqual(['.b', '.a']);
  });
});

describe('parseVisionResult', () => {
  it('parses clean JSON', () => {
    const out = parseVisionResult('{"ads":[{"selector":".a","confidence":0.9}]}', 0.75);
    expect(out).toEqual([{ selector: '.a', confidence: 0.9 }]);
  });

  it('parses fenced JSON', () => {
    const out = parseVisionResult(
      '```json\n{"ads":[{"selector":".b","confidence":0.8}]}\n```',
      0.75,
    );
    expect(out).toEqual([{ selector: '.b', confidence: 0.8 }]);
  });

  it('filters below-threshold hits', () => {
    const out = parseVisionResult(
      '{"ads":[{"selector":".a","confidence":0.9},{"selector":".b","confidence":0.5}]}',
      0.75,
    );
    expect(out).toEqual([{ selector: '.a', confidence: 0.9 }]);
  });

  it('dedupes selectors and caps at 20, sorted desc', () => {
    const ads = Array.from(
      { length: 25 },
      (_, i) => `{"selector":".ad-${i}","confidence":${(0.99 - i * 0.001).toFixed(3)}}`,
    );
    ads.push('{"selector":".ad-0","confidence":0.99}');
    const out = parseVisionResult(`{"ads":[${ads.join(',')}]},`, 0.5);
    expect(out.length).toBe(20);
    expect(out[0].confidence).toBeGreaterThanOrEqual(out[out.length - 1].confidence);
    expect(new Set(out.map((h) => h.selector)).size).toBe(20);

  });

  it('returns [] for garbage', () => {
    expect(parseVisionResult('not json at all {{{', 0.75)).toEqual([]);
    expect(parseVisionResult('', 0.75)).toEqual([]);
    expect(parseVisionResult('{"nope":[]}', 0.75)).toEqual([]);
  });

  it('drops overlong selectors and non-numeric confidence', () => {
    const long = `.${'x'.repeat(400)}`;
    const out = parseVisionResult(
      JSON.stringify({
        ads: [
          { selector: long, confidence: 0.99 },
          { selector: '.ok', confidence: 'high' },
          { selector: '.good', confidence: 0.8 },
        ],
      }),
      0.75,
    );
    expect(out).toEqual([{ selector: '.good', confidence: 0.8 }]);
  });
});
