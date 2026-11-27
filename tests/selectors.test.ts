/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildSelector,
  countMatches,
  cssEscape,
  fingerprintElement,
  isValidSelector,
  resolveSelector,
  textSnippet,
} from '../src/shared/selectors.js';
import { generalizeSelector } from '../src/safety/checker.js';

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('buildSelector', () => {
  it('prefers a unique id', () => {
    document.body.innerHTML = '<button id="saveBtn">Save</button>';
    const el = document.getElementById('saveBtn');
    if (!el) throw new Error('fixture missing');
    expect(buildSelector(el)).toBe('#saveBtn');
  });

  it('uses a test-anchor attribute when there is no id', () => {
    document.body.innerHTML = '<button data-testid="play">Play</button>';
    const el = document.querySelector('button');
    if (!el) throw new Error('fixture missing');
    expect(buildSelector(el)).toBe('button[data-testid="play"]');
  });

  it('always returns a selector that resolves back to the element', () => {
    document.body.innerHTML =
      '<ul><li class="row">one</li><li class="row">two</li><li class="row">three</li></ul>';
    const items = document.querySelectorAll('li');
    for (const item of items) {
      const sel = buildSelector(item);
      expect(document.querySelector(sel)).toBe(item);
    }
  });
});

describe('selector helpers', () => {
  it('validates selectors without throwing', () => {
    expect(isValidSelector('div > .a')).toBe(true);
    expect(isValidSelector('div[')).toBe(false);
    expect(isValidSelector('   ')).toBe(false);
  });

  it('resolves selectors and counts matches', () => {
    document.body.innerHTML = '<p class="note">a</p><p class="note">b</p>';
    expect(resolveSelector('.note')?.textContent).toBe('a');
    expect(resolveSelector('.missing')).toBeNull();
    expect(resolveSelector('p[')).toBeNull();
    expect(countMatches('.note')).toBe(2);
    expect(countMatches('p[')).toBe(-1);
  });

  it('escapes values and snippets text', () => {
    expect(cssEscape('abc')).toBe('abc');
    expect(cssEscape('a"b')).not.toBe('a"b');
    document.body.innerHTML = '<div>  hello   world  </div>';
    const el = document.querySelector('div');
    if (!el) throw new Error('fixture missing');
    expect(textSnippet(el)).toBe('hello world');
    expect(textSnippet(el, 5)).toBe('hello');
  });

  it('fingerprints stable attributes and parent path', () => {
    document.body.innerHTML =
      '<main><form data-testid="login"><input type="password" name="pw" aria-label="Password"></form></main>';
    const input = document.querySelector('input');
    if (!input) throw new Error('fixture missing');
    const fp = fingerprintElement(input);
    expect(fp.tag).toBe('input');
    expect(fp.attributes['type']).toBe('password');
    expect(fp.attributes['aria-label']).toBe('Password');
    expect(fp.parentPath[0]).toBe('form');
  });
});

describe('generalizeSelector (selector generalizer)', () => {
  it('prefers a stable id', () => {
    document.body.innerHTML = '<button id="loginBtn" class="x">In</button>';
    const el = document.querySelector('button');
    if (!el) throw new Error('fixture missing');
    expect(generalizeSelector(el, document)).toBe('#loginBtn');
  });

  it('falls back to a test-anchor attribute', () => {
    document.body.innerHTML = '<button data-testid="checkout">Pay</button>';
    const el = document.querySelector('button');
    if (!el) throw new Error('fixture missing');
    expect(generalizeSelector(el, document)).toBe('button[data-testid="checkout"]');
  });

  it('drops generated hash classes but keeps stable ones', () => {
    document.body.innerHTML = '<div class="css-1a2b3c widget">x</div>';
    const el = document.querySelector('div');
    if (!el) throw new Error('fixture missing');
    const sel = generalizeSelector(el, document);
    expect(sel).toBe('div.widget');
    expect(el.matches(sel)).toBe(true);
  });

  it('rejects hash-like ids in favor of a verifiable chain', () => {
    document.body.innerHTML = '<main><div><span id="a1b2c3d4e5f6">x</span></div></main>';
    const el = document.querySelector('span');
    if (!el) throw new Error('fixture missing');
    const sel = generalizeSelector(el, document);
    expect(sel).not.toContain('#a1b2c3d4e5f6');
    expect(document.querySelector(sel)).toBe(el);
  });

  it('builds a capped ancestor chain for bare elements', () => {
    document.body.innerHTML = '<div><div><div><div><span>deep</span></div></div></div></div>';
    const el = document.querySelector('span');
    if (!el) throw new Error('fixture missing');
    const sel = generalizeSelector(el, document);
    expect(sel.length).toBeLessThanOrEqual(160);
    expect(document.querySelector(sel)).toBe(el);
  });

  it('every generalized selector still matches its element', () => {
    document.body.innerHTML =
      '<header id="top"><nav class="primary"><a data-cy="home" href="/">H</a><a href="/x">X</a></nav></header>';
    for (const el of document.querySelectorAll('header,nav,a')) {
      expect(el.matches(generalizeSelector(el, document))).toBe(true);
    }
  });
});
