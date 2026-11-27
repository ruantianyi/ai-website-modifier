import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SETTINGS,
  LAST_SELECTION_KEY,
  RESTYLE_VERSION,
  SETTINGS_KEY,
  SITE_STYLE_PREFIX,
  compileSiteCss,
  createRule,
  createSiteStyle,
  newRuleId,
  siteStorageKey,
} from '../src/shared/types.js';

describe('createRule', () => {
  it('applies defaults: enabled, user origin, unique id, timestamps', () => {
    const before = Date.now();
    const rule = createRule({ css: '.a { color: red; }' });
    const after = Date.now();
    expect(typeof rule.id).toBe('string');
    expect(rule.id.length).toBeGreaterThan(0);
    expect(rule.css).toBe('.a { color: red; }');
    expect(rule.enabled).toBe(true);
    expect(rule.origin).toBe('user');
    expect(rule.selector).toBeUndefined();
    expect(rule.note).toBeUndefined();
    expect(rule.createdAt).toBeGreaterThanOrEqual(before);
    expect(rule.createdAt).toBeLessThanOrEqual(after);
    expect(rule.updatedAt).toBe(rule.createdAt);
  });

  it('respects explicit overrides', () => {
    const rule = createRule({
      css: '.b { color: blue; }',
      selector: '.b',
      enabled: false,
      origin: 'ai',
      note: 'make links blue',
    });
    expect(rule.selector).toBe('.b');
    expect(rule.enabled).toBe(false);
    expect(rule.origin).toBe('ai');
    expect(rule.note).toBe('make links blue');
  });

  it('omits the note key when no note is given', () => {
    expect('note' in createRule({ css: 'x' })).toBe(false);
  });
});

describe('newRuleId', () => {
  it('returns unique non-empty ids', () => {
    const a = newRuleId();
    const b = newRuleId();
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });
});

describe('createSiteStyle', () => {
  it('starts enabled with no rules at version 1', () => {
    const style = createSiteStyle('github.com');
    expect(style.site).toBe('github.com');
    expect(style.rules).toEqual([]);
    expect(style.enabled).toBe(true);
    expect(style.version).toBe(1);
    expect(style.createdAt).toBeLessThanOrEqual(style.updatedAt);
  });
});

describe('compileSiteCss', () => {
  it('returns empty string when the site is disabled', () => {
    const style = createSiteStyle('github.com');
    style.rules.push(createRule({ css: '.a { color: red; }' }));
    style.enabled = false;
    expect(compileSiteCss(style)).toBe('');
  });

  it('returns empty string for no rules or only-blank rules', () => {
    expect(compileSiteCss(createSiteStyle('github.com'))).toBe('');
    const style = createSiteStyle('github.com');
    style.rules.push(createRule({ css: '   \n  ' }));
    expect(compileSiteCss(style)).toBe('');
  });

  it('merges enabled rules with restyle id markers', () => {
    const style = createSiteStyle('github.com');
    const r1 = createRule({ css: '.a { color: red; }' });
    const r2 = createRule({ css: '.b { color: blue; }' });
    style.rules.push(r1, r2);
    const css = compileSiteCss(style);
    expect(css).toContain(`/* restyle:${r1.id} */`);
    expect(css).toContain(`/* restyle:${r2.id} */`);
    expect(css).toContain('.a { color: red; }');
    expect(css).toContain('.b { color: blue; }');
    expect(css.endsWith('\n')).toBe(true);
  });

  it('skips disabled rules and trims whitespace', () => {
    const style = createSiteStyle('github.com');
    const on = createRule({ css: '  .a { color: red; }  ' });
    const off = createRule({ css: '.b { color: blue; }', enabled: false });
    style.rules.push(on, off);
    const css = compileSiteCss(style);
    expect(css).toContain('.a { color: red; }');
    expect(css).not.toContain('.b { color: blue; }');
    expect(css).not.toContain(`restyle:${off.id}`);
  });
});

describe('storage keys and settings', () => {
  it('derives per-site storage keys from the prefix', () => {
    expect(SITE_STYLE_PREFIX).toBe('restyle_site_');
    expect(siteStorageKey('github.com')).toBe('restyle_site_github.com');
  });

  it('exposes stable settings/selection keys and version', () => {
    expect(SETTINGS_KEY).toBe('restyle_settings');
    expect(LAST_SELECTION_KEY).toBe('restyle_last_selection');
    expect(RESTYLE_VERSION).toBe('0.1.0');
  });

  it('ships safe global defaults', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      globalEnabled: true,
      autoApply: true,
      autoHeal: false,
      badgeEnabled: true,
    });
  });
});
