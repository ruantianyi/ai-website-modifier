import { describe, it, expect } from 'vitest';
import { classifyPrompt } from '../src/popup/intent.js';

describe('classifyPrompt', () => {
  it('pure modify: dark restyle', () => {
    const r = classifyPrompt('Make the header dark with rounded cards');
    expect(r.intent).toBe('modify');
    expect(r.modifyScore).toBeGreaterThan(0);
    expect(r.browseScore).toBe(0);
  });

  it('pure browse: flight booking', () => {
    const r = classifyPrompt('Find me the cheapest flight to Paris and book it');
    expect(r.intent).toBe('browse');
    expect(r.browseScore).toBeGreaterThan(0);
    expect(r.modifyScore).toBe(0);
  });

  it('both: flight + dark', () => {
    const r = classifyPrompt('Book a flight and make the page dark afterwards');
    expect(r.intent).toBe('both');
    expect(r.browseScore).toBeGreaterThan(0);
    expect(r.modifyScore).toBeGreaterThan(0);
  });

  it('empty prompt defaults to modify', () => {
    const r = classifyPrompt('');
    expect(r.intent).toBe('modify');
    expect(r.browseScore).toBe(0);
    expect(r.modifyScore).toBe(0);
  });

  it('ambiguous "make it better" defaults to modify', () => {
    const r = classifyPrompt('make it better');
    expect(r.intent).toBe('modify');
    expect(r.browseScore).toBe(0);
    expect(r.modifyScore).toBe(0);
  });

  it('pure browse: hotel search', () => {
    const r = classifyPrompt('Search for a hotel near the airport');
    expect(r.intent).toBe('browse');
    expect(r.browseScore).toBeGreaterThan(0);
    expect(r.modifyScore).toBe(0);
  });

  it('word boundaries: "finder" is not "find"', () => {
    const r = classifyPrompt('the viewfinder looks good');
    expect(r.intent).toBe('modify');
    expect(r.browseScore).toBe(0);
  });

  it('multi-word browse phrases match', () => {
    const r = classifyPrompt('Please apply for this job posting');
    expect(r.intent).toBe('browse');
    expect(r.browseScore).toBeGreaterThan(0);
  });
});
