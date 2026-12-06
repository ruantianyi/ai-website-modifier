import { describe, it, expect } from 'vitest';
import {
  buildTinyRetryPrompt,
  COMPACT_MAX_SELECTORS,
  extractHtmlSelectors,
  rankCompactSelectors,
} from '../src/ai/router.js';

const RELAY_SELECTORS = ['body', 'html', '.ad-banner', '#topad', '#side', 'main', 'h1', 'p.lead'];

describe('rankCompactSelectors', () => {
  it('ranks prompt-relevant selectors first, drops body/html', () => {
    const out = rankCompactSelectors('Hide the ad banner.', undefined, RELAY_SELECTORS);
    expect(out[0]).toBe('.ad-banner');
    expect(out).not.toContain('body');
    expect(out).not.toContain('html');
    expect(out.length).toBeLessThanOrEqual(COMPACT_MAX_SELECTORS);
  });

  it('keeps snapshot order among equal scores', () => {
    const out = rankCompactSelectors('Hide the ad banner.', undefined, RELAY_SELECTORS);
    expect(out).toEqual(['.ad-banner', '#topad', '#side', 'main', 'h1', 'p.lead']);
  });

  it('caps the menu at 6', () => {
    expect(COMPACT_MAX_SELECTORS).toBe(6);
    const many = ['.a', '.b', '.c', '.d', '.e', '.f', '.g', '.h'];
    expect(rankCompactSelectors('hide it', undefined, many)).toHaveLength(6);
  });

  it('leads with the picked target in element mode', () => {
    const out = rankCompactSelectors('Make it dark.', '#topad', RELAY_SELECTORS);
    expect(out[0]).toBe('#topad');
    expect(out).toHaveLength(6);
  });

  it('allows body/html for page-level intent', () => {
    const out = rankCompactSelectors('Make this page dark.', undefined, ['.card', 'body', 'html']);
    expect(out).toContain('body');
    expect(out).toContain('html');
  });

  it('dedupes and drops blanks', () => {
    const out = rankCompactSelectors('hide it', undefined, ['.x', '', '.x', '  ']);
    expect(out).toEqual(['.x']);
  });
});

describe('extractHtmlSelectors', () => {
  const RELAY_HTML =
    '<div class="ad-banner" id="topad">x</div><div id="side">y</div>' +
    '<main><h1>t</h1><p class="lead">z</p></main>';

  it('pulls class and id hooks, never bare tags', () => {
    expect(extractHtmlSelectors(RELAY_HTML)).toEqual(['.ad-banner', '#topad', '#side', '.lead']);
  });

  it('dedupes, sanitizes, and caps at 40', () => {
    const many = Array.from({ length: 50 }, (_, i) => `class="c${i}"`).join(' ');
    const out = extractHtmlSelectors(`<div class="a!b" ${many}></div>`);
    expect(out).toHaveLength(40);
    expect(out).toContain('.ab');
    expect(extractHtmlSelectors('<div class="x x"></div>')).toEqual([]);
  });

  it('ignores class-like text inside script/style blocks', () => {
    const html =
      '<script>const s = "class=\\"phantom\\" id=\\"ghost\\"";</script>' +
      '<style>.real{color:red}</style><div class="ad-banner">x</div>';
    expect(extractHtmlSelectors(html)).toEqual(['.ad-banner']);
  });

  it('relay-shaped menu ranks .ad-banner first', () => {
    const menu = rankCompactSelectors(
      'Hide the ad banner.',
      undefined,
      extractHtmlSelectors(RELAY_HTML),
    );
    expect(menu).toEqual(['.ad-banner', '#topad', '#side', '.lead']);
  });
});

describe('buildTinyRetryPrompt', () => {
  it('builds the node-verified menu shape', () => {
    const out = buildTinyRetryPrompt({
      prompt: 'Hide the ad banner.',
      presentSelectors: RELAY_SELECTORS,
    }).prompt;
    expect(out).toContain('Hide the ad banner.');
    expect(out).toContain(
      'Choose the best selector from this list: .ad-banner, #topad, #side, main, h1, p.lead',
    );
    expect(out).toMatch(/one CSS rule/i);
    expect(out).toMatch(/Output only CSS, nothing else/);
  });

  it('omits the menu line when no selectors survive', () => {
    const out = buildTinyRetryPrompt({ prompt: 'Hide it.', presentSelectors: ['body', ''] });
    expect(out.prompt).not.toMatch(/Choose the best/);
    expect(out.prompt).toMatch(/Output only CSS, nothing else/);
    expect(out.primeTail).toBe('');
  });

  it('primes hide-intent completions with fence + top selector + display', () => {
    const out = buildTinyRetryPrompt({
      prompt: 'Hide the ad banner.',
      presentSelectors: RELAY_SELECTORS,
    });
    expect(out.primeTail).toBe('```css\n.ad-banner {\n  display:');
    expect(out.prompt.endsWith(`\n\n${out.primeTail}`)).toBe(true);
  });

  it('primes remove/block/delete intents, not other verbs', () => {
    for (const verb of ['Remove', 'Block', 'Delete', 'Dismiss', 'Get rid of']) {
      const out = buildTinyRetryPrompt({
        prompt: `${verb} the sidebar.`,
        presentSelectors: ['#side'],
      });
      expect(out.primeTail).toContain('#side');
    }
    const dark = buildTinyRetryPrompt({ prompt: 'Make it dark.', presentSelectors: ['body'] });
    expect(dark.primeTail).toBe('');
    const hideous = buildTinyRetryPrompt({
      prompt: 'This button is hideous, recolor it.',
      presentSelectors: ['.btn'],
    });
    expect(hideous.primeTail).toBe('');
  });

  it('clamps tiny-model budgets, passes larger models through', async () => {
    const { clampMaxTokensForModel, TINY_MAX_TOKENS } = await import('../src/ai/localModels.js');
    expect(TINY_MAX_TOKENS).toBe(256);
    // Llama 3.2 1B Transformers entry: quality 2 -> clamped.
    expect(clampMaxTokensForModel(512, 'Xenova/Llama-3.2-1B-Instruct')).toBe(256);
    expect(clampMaxTokensForModel(128, 'Xenova/Llama-3.2-1B-Instruct')).toBe(128);
    // WebLLM 1.5B coder: quality 3 -> untouched.
    expect(clampMaxTokensForModel(512, 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC')).toBe(512);
    // Nano + unknown models pass through.
    expect(clampMaxTokensForModel(512, 'chrome-nano')).toBe(512);
    expect(clampMaxTokensForModel(512, 'nope')).toBe(512);
    expect(clampMaxTokensForModel(512)).toBe(512);
  });

  it('clamps tiny-model temperature to the browser-verified value', async () => {
    const { clampTemperatureForModel, TINY_MAX_TEMPERATURE } = await import(
      '../src/ai/localModels.js'
    );
    expect(TINY_MAX_TEMPERATURE).toBe(0.2);
    expect(clampTemperatureForModel(0.3, 'Xenova/Llama-3.2-1B-Instruct')).toBe(0.2);
    expect(clampTemperatureForModel(0.2, 'Xenova/Llama-3.2-1B-Instruct')).toBe(0.2);
    expect(clampTemperatureForModel(0.7, 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC')).toBe(0.7);
    expect(clampTemperatureForModel(0.7, 'chrome-nano')).toBe(0.7);
    expect(clampTemperatureForModel(0.7)).toBe(0.7);
  });
});
