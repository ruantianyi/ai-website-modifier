/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAFETY_RULES,
  browserDom,
  checkForBreakage,
  isAuthElement,
  isCommerceElement,
  isMediaElement,
  isOwnUi,
  summarizeSafety,
} from '../src/safety/checker.js';

beforeEach(() => {
  document.body.innerHTML = '';
});

function ruleIdsFor(html: string, url = 'https://example.com/'): string[] {
  document.body.innerHTML = html;
  return checkForBreakage(url, browserDom(document)).findings.map((f) => f.ruleId);
}

describe('SAFETY_RULES', () => {
  it('declares a unique id per rule with category and severity', () => {
    const ids = SAFETY_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('auth-hidden');
    expect(ids).toContain('checkout-hidden');
    expect(ids).toContain('media-hidden');
    expect(ids).toContain('button-unclickable');
    for (const rule of SAFETY_RULES) {
      expect(rule.title.length).toBeGreaterThan(0);
      expect(['broken', 'degraded']).toContain(rule.severity);
    }
  });
});

describe('critical-element matchers', () => {
  it('recognizes auth, commerce, and media elements', () => {
    document.body.innerHTML = `
      <form action="/login" id="f"><input type="password" id="pw"></form>
      <button class="checkout-btn" id="co">Pay</button>
      <video id="v"></video>
      <div class="author-bio" id="bio">by Jane</div>`;
    const byId = (id: string): Element => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`missing #${id}`);
      return el;
    };
    expect(isAuthElement(byId('f'))).toBe(true);
    expect(isAuthElement(byId('pw'))).toBe(true);
    expect(isCommerceElement(byId('co'))).toBe(true);
    expect(isMediaElement(byId('v'))).toBe(true);
    // "author" must not match the auth pattern.
    expect(isAuthElement(byId('bio'))).toBe(false);
    expect(isCommerceElement(byId('bio'))).toBe(false);
  });

  it('recognizes the extension’s own UI', () => {
    document.body.innerHTML = '<div data-restyle-ui id="a"></div><div id="restyle-x" ></div><div id="plain"></div>';
    const byId = (id: string): Element => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`missing #${id}`);
      return el;
    };
    expect(isOwnUi(byId('a'))).toBe(true);
    expect(isOwnUi(byId('restyle-x'))).toBe(true);
    expect(isOwnUi(byId('plain'))).toBe(false);
  });
});

describe('checkForBreakage', () => {
  it('reports clean for a healthy page', () => {
    const result = checkForBreakage(
      'https://www.youtube.com/watch?v=abc',
      browserDom(document),
    );
    document.body.innerHTML = `
      <form action="/login"><input type="password" name="pw"><button>Sign in</button></form>
      <video controls></video>
      <button class="checkout">Pay now</button>`;
    const rerun = checkForBreakage('https://www.youtube.com/watch?v=abc', browserDom(document));
    expect(result.findings).toEqual([]);
    expect(rerun.findings).toEqual([]);
    expect(rerun.broken).toBe(false);
    expect(rerun.domain).toBe('www.youtube.com');
  });

  it('flags a hidden password field as auth-hidden (broken)', () => {
    document.body.innerHTML = '<form action="/login"><input type="password" style="display: none"></form>';
    const result = checkForBreakage('https://example.com/login', browserDom(document));
    expect(result.broken).toBe(true);
    expect(result.findings.map((f) => f.ruleId)).toEqual(['auth-hidden']);
    expect(result.findings[0].severity).toBe('broken');
    expect(result.findings[0].evidence).toContain('display: none');
  });

  it('flags login controls hidden via an ancestor', () => {
    document.body.innerHTML =
      '<div class="signin-modal" style="display: none"><button class="login-btn">Log in</button></div>';
    expect(ruleIdsFor(document.body.innerHTML)).toContain('auth-hidden');
  });

  it('flags unclickable login buttons', () => {
    expect(
      ruleIdsFor('<button class="login-btn" style="pointer-events: none">Log in</button>'),
    ).toEqual(['auth-unclickable']);
  });

  it('flags hidden and unclickable checkout elements', () => {
    expect(ruleIdsFor('<button class="checkout-btn" style="visibility: hidden">Pay</button>')).toEqual([
      'checkout-hidden',
    ]);
    expect(ruleIdsFor('<a class="cart-link" style="pointer-events: none" href="/cart">Cart</a>')).toEqual([
      'checkout-unclickable',
    ]);
  });

  it('flags hidden video and blocked media controls', () => {
    expect(ruleIdsFor('<video style="display: none"></video>')).toEqual(['media-hidden']);
    expect(ruleIdsFor('<video controls style="pointer-events: none"></video>')).toEqual([
      'media-controls-blocked',
    ]);
    const hidden = checkForBreakage('https://example.com/', browserDom(document));
    expect(hidden.findings[0].severity).toBe('degraded');
  });

  it('flags unclickable and zero-size buttons, grouped per rule', () => {
    document.body.innerHTML = `
      <button id="b1" style="pointer-events: none">one</button>
      <button id="b2" style="pointer-events: none">two</button>
      <a id="ok" href="/fine">fine</a>`;
    const result = checkForBreakage('https://example.com/', browserDom(document));
    expect(result.findings.map((f) => f.ruleId)).toEqual(['button-unclickable']);
    expect(result.findings[0].totalAffected).toBe(2);
    expect(result.broken).toBe(false);

    expect(ruleIdsFor('<button style="width: 0; height: 0">gone</button>')).toEqual(['button-zero-size']);
  });

  it('ignores disabled, aria-hidden, and type=hidden controls', () => {
    expect(
      ruleIdsFor(`
        <button disabled style="pointer-events: none">off</button>
        <button aria-hidden="true" style="pointer-events: none">decoy</button>
        <input type="hidden" name="otp_token" value="1">`),
    ).toEqual([]);
  });

  it('skips attribute-only hidden and the extension’s own UI', () => {
    expect(ruleIdsFor('<button class="login-btn" hidden>Log in</button>')).toEqual([]);
    expect(ruleIdsFor('<div id="restyle-picker-ui" style="display: none"></div>')).toEqual([]);
  });

  it('flags a suspicious fullscreen overlay but not bottom banners or dialogs', () => {
    expect(
      ruleIdsFor('<div style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 99999"></div>'),
    ).toEqual(['fullscreen-overlay']);
    // Cookie-style bottom banner: fixed but not fullscreen.
    expect(
      ruleIdsFor('<div class="cookie-banner" style="position: fixed; bottom: 0; left: 0; z-index: 99999">Hi</div>'),
    ).toEqual([]);
    // Fullscreen login modal with interactive children: covered by other rules, not the overlay rule.
    expect(
      ruleIdsFor(
        '<div style="position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 99999"><form action="/login"><input type="password"></form></div>',
      ),
    ).toEqual([]);
  });

  it('summarizes results for humans', () => {
    document.body.innerHTML = '<video style="display: none"></video>';
    const result = checkForBreakage('https://example.com/', browserDom(document));
    expect(summarizeSafety(result)).toContain('1 breaking');
    document.body.innerHTML = '<button>fine</button>';
    const clean = checkForBreakage('https://example.com/', browserDom(document));
    expect(summarizeSafety(clean)).toContain('No breakage');
  });
});
