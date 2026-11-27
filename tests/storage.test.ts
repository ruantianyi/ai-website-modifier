import { describe, expect, it } from 'vitest';
import { store } from '../src/storage/store.js';
import { domainOf, normalizeDomain, rulesKeyFor, versionsKeyFor } from '../src/storage/keys.js';
import {
  deleteRule,
  listRules,
  loadDomainRules,
  matchScore,
  pathOf,
  resolveRules,
  setRuleEnabled,
  upsertRule,
} from '../src/storage/rules.js';

describe('storage keys', () => {
  it('normalizes domains', () => {
    expect(normalizeDomain('HTTPS://Example.COM:8080/a?b=1')).toBe('example.com');
    expect(normalizeDomain('example.com.')).toBe('example.com');
    expect(normalizeDomain('  Sub.Example.com/path ')).toBe('sub.example.com');
  });

  it('extracts domains from urls', () => {
    expect(domainOf('https://news.example.com/article/1')).toBe('news.example.com');
    expect(domainOf('not a url')).toBe('');
  });

  it('builds collision-free keys', () => {
    expect(rulesKeyFor('Example.com')).toBe('restyle:rules:example.com');
    expect(versionsKeyFor('Example.com')).toBe('restyle:versions:example.com');
    expect(rulesKeyFor('a.com')).not.toBe(rulesKeyFor('b.com'));
  });
});

describe('store (memory fallback, no chrome)', () => {
  it('gets with fallback, sets, and removes', async () => {
    const key = 'qa:store:basic';
    expect(await store.get(key, 'fallback')).toBe('fallback');
    await store.set(key, { n: 1 });
    expect(await store.get(key, {})).toEqual({ n: 1 });
    await store.remove(key);
    expect(await store.get(key, 'fallback')).toBe('fallback');
  });

  it('supports getMany/setMany/update', async () => {
    await store.setMany({ 'qa:store:m1': 1, 'qa:store:m2': 2 });
    expect(await store.getMany(['qa:store:m1', 'qa:store:m2', 'qa:store:missing'])).toEqual({
      'qa:store:m1': 1,
      'qa:store:m2': 2,
    });
    const next = await store.update('qa:store:m1', 0, (prev) => prev + 10);
    expect(next).toBe(11);
    expect(await store.get('qa:store:m1', 0)).toBe(11);
  });

  it('notifies listeners and honors unsubscribe', async () => {
    const seen: string[] = [];
    const off = store.onChange((changes) => {
      for (const key of Object.keys(changes)) seen.push(key);
    });
    await store.set('qa:store:watch', 1);
    off();
    await store.set('qa:store:watch', 2);
    expect(seen).toEqual(['qa:store:watch']);
  });
});

describe('path matching', () => {
  it('scores specificity: exact > prefix > wildcard > none', () => {
    expect(matchScore('*', '/anything')).toBe(1);
    expect(matchScore('/blog/*', '/blog/a')).toBe(2);
    expect(matchScore('/blog/*', '/blog')).toBe(2);
    expect(matchScore('/about', '/about')).toBe(3);
    expect(matchScore('/about', '/other')).toBe(0);
    expect(matchScore('/blog/*', '/other')).toBe(0);
  });

  it('extracts pathnames', () => {
    expect(pathOf('https://example.com/a/b?x=1')).toBe('/a/b');
    expect(pathOf('garbage')).toBe('/');
  });

  it('resolves most-specific-first and skips disabled rules', async () => {
    const domain = 'resolve.example.com';
    await upsertRule(domain, { name: 'wide', pathPattern: '*', css: '.a{}', priority: 100 });
    await upsertRule(domain, { name: 'prefix', pathPattern: '/blog/*', css: '.b{}' });
    await upsertRule(domain, { name: 'exact', pathPattern: '/blog/a', css: '.c{}' });
    const off = await upsertRule(domain, { name: 'off', pathPattern: '/blog/a', css: '.d{}' });
    await setRuleEnabled(domain, off.id, false);

    const resolved = resolveRules(await loadDomainRules(domain), 'https://resolve.example.com/blog/a');
    expect(resolved.map((r) => r.name)).toEqual(['exact', 'prefix', 'wide']);
  });
});

describe('rule CRUD', () => {
  it('upserts, lists, toggles, and deletes', async () => {
    const domain = 'crud.example.com';
    const created = await upsertRule(domain, { name: 'dark', pathPattern: '*', css: '.x{}' });
    expect(created.id).toMatch(/^r_/);
    expect(await listRules(domain)).toHaveLength(1);

    const updated = await upsertRule(domain, { id: created.id, name: 'darker', css: '.y{}' });
    expect(updated.name).toBe('darker');
    expect(updated.css).toBe('.y{}');
    expect((await listRules(domain))).toHaveLength(1);

    expect((await setRuleEnabled(domain, created.id, false))?.enabled).toBe(false);
    expect(await setRuleEnabled(domain, 'missing', true)).toBeUndefined();

    expect(await deleteRule(domain, created.id)).toBe(true);
    expect(await deleteRule(domain, created.id)).toBe(false);
    expect(await listRules(domain)).toHaveLength(0);
  });

  it('returns empty rules for unparseable domains', async () => {
    expect((await loadDomainRules('://bad')).rules).toEqual([]);
  });
});
