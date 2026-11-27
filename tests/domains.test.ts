import { describe, it, expect } from 'vitest';
import {
  InvalidSiteKeyError,
  candidateKeys,
  canonicalSiteKey,
  isHttpUrl,
  isValidSiteKey,
  rootDomain,
  siteKeyForUrl,
  siteMatches,
  tryCanonicalSiteKey,
} from '../src/shared/domains.js';

describe('isValidSiteKey', () => {
  it('accepts normal hostnames and rejects bad shapes', () => {
    expect(isValidSiteKey('github.com')).toBe(true);
    expect(isValidSiteKey('a.b.example.com')).toBe(true);
    expect(isValidSiteKey('localhost')).toBe(true);
    expect(isValidSiteKey('')).toBe(false);
    expect(isValidSiteKey('UPPER.COM')).toBe(false);
    expect(isValidSiteKey('-lead.com')).toBe(false);
    expect(isValidSiteKey('trail-.com')).toBe(false);
    expect(isValidSiteKey('has space.com')).toBe(false);
    expect(isValidSiteKey('x'.repeat(254))).toBe(false);
  });
});

describe('canonicalSiteKey', () => {
  it('canonicalizes full URLs: lowercases and strips scheme/port/path', () => {
    expect(canonicalSiteKey('https://GitHub.COM:443/search?q=1')).toBe('github.com');
    expect(canonicalSiteKey('http://localhost:3000/app')).toBe('localhost');
  });

  it('handles bare hosts with ports, paths, and trailing dots', () => {
    expect(canonicalSiteKey('Example.COM:8080/some/page')).toBe('example.com');
    expect(canonicalSiteKey('example.com.')).toBe('example.com');
    expect(canonicalSiteKey('  Sub.Example.com  ')).toBe('sub.example.com');
  });

  it('keeps deep subdomains intact', () => {
    expect(canonicalSiteKey('https://a.b.example.com/x')).toBe('a.b.example.com');
  });

  it('throws InvalidSiteKeyError for empty or malformed input', () => {
    expect(() => canonicalSiteKey('')).toThrowError(InvalidSiteKeyError);
    expect(() => canonicalSiteKey('   ')).toThrowError(InvalidSiteKeyError);
    expect(() => canonicalSiteKey('not a host!!')).toThrowError(InvalidSiteKeyError);
    expect(() => canonicalSiteKey('https://://bad')).toThrowError(InvalidSiteKeyError);
  });

  it('exposes the offending input on the error', () => {
    try {
      canonicalSiteKey('bad host!!');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidSiteKeyError);
      expect((err as InvalidSiteKeyError).input).toBe('bad host!!');
      expect((err as InvalidSiteKeyError).name).toBe('InvalidSiteKeyError');
    }
  });
});

describe('tryCanonicalSiteKey', () => {
  it('returns undefined instead of throwing', () => {
    expect(tryCanonicalSiteKey('github.com')).toBe('github.com');
    expect(tryCanonicalSiteKey('nope not a host!!')).toBeUndefined();
  });
});

describe('siteKeyForUrl', () => {
  it('extracts keys from http(s) URLs only', () => {
    expect(siteKeyForUrl('https://Sub.GitHub.com:8443/x')).toBe('sub.github.com');
    expect(siteKeyForUrl('http://example.com./')).toBe('example.com');
    expect(siteKeyForUrl('chrome://extensions')).toBeUndefined();
    expect(siteKeyForUrl('about:blank')).toBeUndefined();
    expect(siteKeyForUrl('file:///tmp/x.html')).toBeUndefined();
    expect(siteKeyForUrl('not a url')).toBeUndefined();
  });
});

describe('isHttpUrl', () => {
  it('detects http(s) URLs', () => {
    expect(isHttpUrl('https://example.com')).toBe(true);
    expect(isHttpUrl('http://example.com')).toBe(true);
    expect(isHttpUrl('ftp://example.com')).toBe(false);
    expect(isHttpUrl('garbage')).toBe(false);
  });
});

describe('candidateKeys', () => {
  it('returns the inheritance chain most-specific-first', () => {
    expect(candidateKeys('a.b.example.com')).toEqual(['a.b.example.com', 'b.example.com', 'example.com']);
  });

  it('handles two-label and single-label hosts', () => {
    expect(candidateKeys('example.com')).toEqual(['example.com']);
    expect(candidateKeys('localhost')).toEqual(['localhost']);
  });
});

describe('siteMatches', () => {
  it('matches exact hosts and true subdomains only', () => {
    expect(siteMatches('example.com', 'example.com')).toBe(true);
    expect(siteMatches('example.com', 'a.example.com')).toBe(true);
    expect(siteMatches('example.com', 'a.b.example.com')).toBe(true);
    expect(siteMatches('example.com', 'notexample.com')).toBe(false);
    expect(siteMatches('example.com', 'evilexample.com')).toBe(false);
    expect(siteMatches('example.com', 'other.org')).toBe(false);
  });
});

describe('rootDomain', () => {
  it('keeps the last two labels', () => {
    expect(rootDomain('a.b.example.com')).toBe('example.com');
    expect(rootDomain('example.com')).toBe('example.com');
    expect(rootDomain('localhost')).toBe('localhost');
  });
});
