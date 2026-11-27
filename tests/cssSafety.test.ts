import { describe, it, expect } from 'vitest';
import {
  BUILTIN_SAFE_HOSTS,
  CssSafetyError,
  TRACKER_HOSTS,
  assertSafeCSS,
  extractUrls,
  isTrackerUrl,
  parseCssRules,
  sanitizeCSS,
  scanFatal,
} from '../src/ai/cssSafety.js';

describe('sanitizeCSS benign input', () => {
  it('keeps safe CSS untouched', () => {
    const css = '.a { color: red; margin: 0; }';
    const r = sanitizeCSS(css);
    expect(r.ok).toBe(true);
    expect(r.modified).toBe(false);
    expect(r.blocked).toEqual([]);
    expect(r.css).toContain('color: red');
  });
});

describe('fatal-pattern rejection', () => {
  it('rejects style breakouts wholesale', () => {
    const r = sanitizeCSS('.a { color: red; } </style><script>alert(1)</script>');
    expect(r.ok).toBe(false);
    expect(r.css).toBe('');
    expect(r.blocked).toContain('malicious-input');
    expect(r.rejected).toMatch(/Rejected malicious CSS/);
  });

  it('rejects javascript: and vbscript: URLs', () => {
    expect(sanitizeCSS('.a { background: url("javascript:alert(1)"); }').ok).toBe(false);
    expect(sanitizeCSS('.a { background: url("VBSCRIPT:msgbox(1)"); }').ok).toBe(false);
  });

  it('rejects data:text/html URLs', () => {
    const r = sanitizeCSS('.a { background: url("data:text/html,<b>x</b>"); }');
    expect(r.ok).toBe(false);
    expect(r.blocked).toContain('malicious-input');
  });

  it('scanFatal names each fatal reason without sanitizing', () => {
    const reasons = scanFatal('x</style>y javascript:z');
    expect(reasons.length).toBeGreaterThanOrEqual(2);
    expect(scanFatal('.a { color: red; }')).toEqual([]);
  });
});

describe('per-declaration vectors', () => {
  it('drops expression()/behavior/-moz-binding but keeps the rest', () => {
    const r = sanitizeCSS('.a { width: expression(alert(1)); color: red; }');
    expect(r.ok).toBe(true);
    expect(r.modified).toBe(true);
    expect(r.blocked).toContain('css-expression');
    expect(r.css).toContain('color: red');
    expect(r.css).not.toContain('expression');

    expect(sanitizeCSS('.a { behavior: url(x.htc); color: red; }').blocked).toContain('css-behavior');
    expect(sanitizeCSS('.a { -moz-binding: url(x.xml); color: red; }').blocked).toContain('moz-binding');
  });
});

describe('@import handling', () => {
  it('blocks imports from unknown hosts', () => {
    const r = sanitizeCSS('@import url("https://evil.example/x.css"); .a { color: red; }');
    expect(r.ok).toBe(true);
    expect(r.modified).toBe(true);
    expect(r.blocked).toContain('unknown-import-host');
    expect(r.css).toContain('color: red');
    expect(r.css).not.toContain('@import');
  });

  it('allows relative imports and built-in safe hosts', () => {
    const rel = sanitizeCSS('@import "styles/foo.css";');
    expect(rel.ok).toBe(true);
    expect(rel.css).toContain('@import');

    const host = BUILTIN_SAFE_HOSTS[0];
    const ok = sanitizeCSS(`@import url("https://${host}/x.css");`);
    expect(ok.ok).toBe(true);
    expect(ok.css).toContain('@import');
  });

  it('blocks imports to tracking hosts', () => {
    const r = sanitizeCSS('@import url("https://google-analytics.com/x.css");');
    expect(r.blocked).toContain('tracker-import');
    expect(r.css).not.toContain('@import');
  });
});

describe('URL handling in declarations', () => {
  it('drops declarations pointing at tracker hosts', () => {
    const r = sanitizeCSS('.a { background: url("https://google-analytics.com/collect"); color: red; }');
    expect(r.ok).toBe(true);
    expect(r.blocked).toContain('tracking-pixel');
    expect(r.css).toContain('color: red');
    expect(r.css).not.toContain('google-analytics');
  });

  it('warns on third-party URLs by default, drops them with externalUrls=block', () => {
    const warned = sanitizeCSS('.a { background: url("https://example.com/bg.png"); }');
    expect(warned.css).toContain('example.com');
    expect(warned.warnings.some((w) => w.severity === 'warn')).toBe(true);

    const dropped = sanitizeCSS('.a { background: url("https://example.com/bg.png"); }', {
      externalUrls: 'block',
    });
    expect(dropped.blocked).toContain('external-url');
    expect(dropped.css).not.toContain('example.com');
  });

  it('allows data:image URLs by default and drops them when disabled', () => {
    const tiny = 'data:image/png;base64,iVBORw0KGgo=';
    const kept = sanitizeCSS(`.a { background: url("${tiny}"); }`);
    expect(kept.css).toContain('data:image');

    const dropped = sanitizeCSS(`.a { background: url("${tiny}"); }`, { allowDataImages: false });
    expect(dropped.blocked).toContain('data-image');
  });
});

describe('overlay positioning', () => {
  it('keeps position:fixed rules (module conservatively never flags overlays)', () => {
    const css = '.banner { position: fixed; top: 0; left: 0; right: 0; }';
    expect(sanitizeCSS(css, { blockOverlays: true }).css).toContain('position: fixed');
    expect(sanitizeCSS(css).css).toContain('position: fixed');
  });
});

describe('oversize input', () => {
  it('rejects stylesheets over maxBytes', () => {
    const r = sanitizeCSS('a'.repeat(200), { maxBytes: 100 });
    expect(r.ok).toBe(false);
    expect(r.css).toBe('');
    expect(r.blocked).toContain('oversize');
  });
});

describe('helpers', () => {
  it('isTrackerUrl matches the tracker list case-insensitively', () => {
    expect(TRACKER_HOSTS.length).toBeGreaterThan(0);
    expect(isTrackerUrl('https://GOOGLE-ANALYTICS.com/x')).toBe(true);
    expect(isTrackerUrl('https://example.com/x')).toBe(false);
  });

  it('extractUrls unquotes every url() target', () => {
    expect(extractUrls('.a { background: url("a.png") no-repeat url(b.png); }')).toEqual(['a.png', 'b.png']);
    expect(extractUrls('.a { color: red; }')).toEqual([]);
  });

  it('parseCssRules splits top-level rules and flags at-rules', () => {
    const rules = parseCssRules('@import "x.css"; .a { color: red; }');
    expect(rules).toHaveLength(2);
    expect(rules[0].atRule).toBe(true);
    expect(rules[1].prelude).toBe('.a');
    expect(rules[1].body).toContain('color: red');
  });
});

describe('assertSafeCSS', () => {
  it('returns clean CSS and throws CssSafetyError on blocked/rejected input', () => {
    expect(assertSafeCSS('.a { color: red; }')).toContain('color: red');
    expect(() => assertSafeCSS('.a { width: expression(alert(1)); }')).toThrowError(CssSafetyError);
    expect(() => assertSafeCSS('x</style>y')).toThrowError(CssSafetyError);
  });

  it('carries machine-readable blocked codes on the error', () => {
    try {
      assertSafeCSS('.a { width: expression(alert(1)); }');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(CssSafetyError);
      expect((err as CssSafetyError).reasons).toContain('css-expression');
      expect((err as CssSafetyError).name).toBe('CssSafetyError');
    }
  });
});
