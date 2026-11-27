import { describe, it, expect } from 'vitest';
import {
  ANCHOR_ATTRIBUTES,
  FINGERPRINT_ATTRIBUTES,
  buildSelector,
  countMatches,
  cssEscape,
  fingerprintElement,
  isValidSelector,
  resolveSelector,
  textSnippet,
} from '../src/shared/selectors.js';

// Minimal Element stand-in: only the members the module reads.
function fakeEl(opts: {
  tag?: string;
  id?: string | null;
  attrs?: Record<string, string>;
  classes?: string[];
  text?: string;
  parent?: any;
  ownerDocument?: any;
} = {}): any {
  return {
    tagName: (opts.tag ?? 'div').toUpperCase(),
    classList: [...(opts.classes ?? [])],
    getAttribute: (name: string): string | null => {
      if (name === 'id') return opts.id ?? null;
      return opts.attrs?.[name] ?? null;
    },
    parentElement: opts.parent ?? null,
    textContent: opts.text ?? '',
    children: [],
    ownerDocument: opts.ownerDocument ?? null,
  };
}

function htmlDocEl(): any {
  return {
    tagName: 'HTML',
    classList: [],
    getAttribute: () => null,
    parentElement: null,
    textContent: '',
    children: [],
  };
}

describe('selector anchor constants', () => {
  it('prefers data-testid first among anchor attributes', () => {
    expect(ANCHOR_ATTRIBUTES[0]).toBe('data-testid');
    expect([...ANCHOR_ATTRIBUTES]).toContain('data-cy');
    expect([...ANCHOR_ATTRIBUTES]).toContain('data-component');
  });

  it('captures accessibility attributes in fingerprints', () => {
    expect([...FINGERPRINT_ATTRIBUTES]).toContain('aria-label');
    expect([...FINGERPRINT_ATTRIBUTES]).toContain('role');
  });
});

describe('cssEscape', () => {
  it('leaves plain identifiers untouched', () => {
    expect(cssEscape('profile-card_123')).toBe('profile-card_123');
  });

  it('escapes special chars when native CSS.escape is unavailable', () => {
    const g = globalThis as any;
    const saved = g.CSS;
    try {
      delete g.CSS;
      expect(cssEscape('foo bar')).toBe('foo\\ bar');
      expect(cssEscape('#a.b')).toBe('\\#a\\.b');
    } finally {
      if (saved === undefined) delete g.CSS;
      else g.CSS = saved;
    }
  });
});

describe('buildSelector stability', () => {
  it('prefers a unique #id over classes', () => {
    const html = htmlDocEl();
    const el = fakeEl({
      id: 'profile-card',
      classes: ['css-1a2b3c', 'x9'],
      ownerDocument: { documentElement: html },
    });
    const root = { querySelectorAll: (sel: string) => ({ length: sel === '#profile-card' ? 1 : 0 }) };
    expect(buildSelector(el as unknown as Element, root as unknown as ParentNode)).toBe('#profile-card');
  });

  it('prefers a data-testid hook over hashed classes', () => {
    const html = htmlDocEl();
    const el = fakeEl({
      attrs: { 'data-testid': 'save-btn' },
      classes: ['css-9f8e7d', 'x1'],
      ownerDocument: { documentElement: html },
    });
    const want = 'div[data-testid="save-btn"]';
    const root = { querySelectorAll: (sel: string) => ({ length: sel === want ? 1 : 0 }) };
    expect(buildSelector(el as unknown as Element, root as unknown as ParentNode)).toBe(want);
  });

  it('falls back to a longer path when the short hook is not unique', () => {
    const html = htmlDocEl();
    const el = fakeEl({ id: 'dup', ownerDocument: { documentElement: html } });
    const root = {
      querySelectorAll: (sel: string) => ({ length: sel === 'html > #dup' ? 1 : 2 }),
    };
    expect(buildSelector(el as unknown as Element, root as unknown as ParentNode)).toBe('html > #dup');
  });
});

describe('resolveSelector / countMatches', () => {
  it('resolves via the provided root without touching document', () => {
    const marker = fakeEl({ id: 'm' });
    const root = { querySelector: (sel: string) => (sel === '.x' ? marker : null) };
    expect(resolveSelector('.x', root as unknown as ParentNode)).toBe(marker);
    expect(resolveSelector('.missing', root as unknown as ParentNode)).toBeNull();
  });

  it('returns null when the root throws (invalid selector)', () => {
    const root = {
      querySelector: () => {
        throw new Error('bad selector');
      },
    };
    expect(resolveSelector('[[[', root as unknown as ParentNode)).toBeNull();
  });

  it('counts matches and reports -1 for invalid selectors', () => {
    const okRoot = { querySelectorAll: () => [{}, {}, {}] };
    expect(countMatches('.x', okRoot as unknown as ParentNode)).toBe(3);
    const badRoot = {
      querySelectorAll: () => {
        throw new Error('bad selector');
      },
    };
    expect(countMatches('[[[', badRoot as unknown as ParentNode)).toBe(-1);
  });
});

describe('isValidSelector (trivial document stub)', () => {
  it('validates without a real DOM', () => {
    const g = globalThis as any;
    const saved = g.document;
    g.document = {
      createDocumentFragment: () => ({
        querySelector: (sel: string) => {
          if (sel.includes('[[[')) throw new Error('invalid');
        },
      }),
    };
    try {
      expect(isValidSelector('.a > #b')).toBe(true);
      expect(isValidSelector('[[[')).toBe(false);
      expect(isValidSelector('   ')).toBe(false);
    } finally {
      if (saved === undefined) delete g.document;
      else g.document = saved;
    }
  });
});

describe('textSnippet', () => {
  it('collapses whitespace and caps length', () => {
    expect(textSnippet(fakeEl({ text: '  hello   world  ' }) as unknown as Element)).toBe('hello world');
    expect(textSnippet(fakeEl({ text: 'hello world' }) as unknown as Element, 5)).toBe('hello');
  });

  it('returns undefined for empty text', () => {
    expect(textSnippet(fakeEl({ text: '   ' }) as unknown as Element)).toBeUndefined();
  });
});

describe('fingerprintElement', () => {
  it('captures tag, id, classes, attrs, snippet, and parent path', () => {
    const form = fakeEl({ tag: 'form' });
    const div = fakeEl({ tag: 'div', parent: form });
    const el = fakeEl({
      tag: 'input',
      id: 'q',
      attrs: { 'data-testid': 'search', 'aria-label': 'Search' },
      classes: ['a', 'b'],
      text: '  hello  ',
      parent: div,
    });
    const fp = fingerprintElement(el as unknown as Element);
    expect(fp.tag).toBe('input');
    expect(fp.id).toBe('q');
    expect(fp.classes).toEqual(['a', 'b']);
    expect(fp.attributes['data-testid']).toBe('search');
    expect(fp.attributes['aria-label']).toBe('Search');
    expect(fp.textSnippet).toBe('hello');
    expect(fp.parentPath).toEqual(['div', 'form']);
  });
});
