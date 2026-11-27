import { describe, it, expect } from 'vitest';
import { coerceAction, extractActionJson } from '../src/auto/agent.js';

describe('extractActionJson', () => {
  it('parses fenced JSON', () => {
    expect(extractActionJson('```json\n{"action":"done","summary":"ok"}\n```')).toEqual({
      action: 'done',
      summary: 'ok',
    });
  });

  it('finds JSON inside prose', () => {
    expect(extractActionJson('Sure! {"action":"back"} Let me go.')).toEqual({ action: 'back' });
  });

  it('returns null for non-JSON', () => {
    expect(extractActionJson('no json here')).toBeNull();
    expect(extractActionJson('{"action":')).toBeNull();
    expect(extractActionJson('[1,2,3]')).toBeNull();
  });
});

describe('coerceAction', () => {
  it('accepts every valid action with clamping', () => {
    expect(coerceAction({ action: 'goto', url: 'example.com' })).toMatchObject({
      action: 'goto',
      url: 'example.com',
    });
    expect(coerceAction({ action: 'click', selector: '#a' })).toMatchObject({
      action: 'click',
      selector: '#a',
    });
    expect(coerceAction({ action: 'click_text', text: 'More' })).toMatchObject({
      action: 'click_text',
      text: 'More',
    });
    expect(coerceAction({ action: 'type', selector: 'input', text: 'hi' })).toMatchObject({
      action: 'type',
      mode: 'human',
    });
    expect(coerceAction({ action: 'type', selector: 'input', text: 'hi', mode: 'paste' })).toMatchObject({
      mode: 'paste',
    });
    // Unknown modes fall back to human.
    expect(coerceAction({ action: 'type', selector: 'input', text: 'hi', mode: 'evil' })).toMatchObject({
      mode: 'human',
    });
    // Scroll and wait clamp to safe ranges.
    expect(coerceAction({ action: 'scroll', pixels: 99999 })).toMatchObject({ pixels: 4000 });
    expect(coerceAction({ action: 'scroll', pixels: -99999 })).toMatchObject({ pixels: -4000 });
    expect(coerceAction({ action: 'wait', ms: 99999 })).toMatchObject({ ms: 8000 });
    expect(coerceAction({ action: 'wait', ms: 0 })).toMatchObject({ ms: 200 });
    expect(coerceAction({ action: 'back' })).toMatchObject({ action: 'back' });
    expect(coerceAction({ action: 'done', summary: 'x'.repeat(5000) })).toMatchObject({
      action: 'done',
    });
    const done = coerceAction({ action: 'done', summary: 'x'.repeat(5000) });
    expect((done as { summary: string }).summary.length).toBe(1000);
  });

  it('rejects malformed or dangerous actions', () => {
    expect(coerceAction({ action: 'nuke' })).toBeNull();
    expect(coerceAction({})).toBeNull();
    expect(coerceAction({ action: 'goto' })).toBeNull();
    expect(coerceAction({ action: 'goto', url: '   ' })).toBeNull();
    expect(coerceAction({ action: 'click' })).toBeNull();
    expect(coerceAction({ action: 'type', selector: 'input' })).toBeNull();
    expect(coerceAction({ action: 'type', selector: 'input', text: 'x'.repeat(5000) })).toBeNull();
    expect(coerceAction({ action: 'scroll', pixels: Number.NaN })).toBeNull();
    expect(coerceAction({ action: 'scroll' })).toBeNull();
    expect(coerceAction({ action: 'wait', ms: 'later' })).toBeNull();
  });

  it('truncates long strings', () => {
    const a = coerceAction({ action: 'click_text', text: 'y'.repeat(500), reason: 'z'.repeat(500) });
    expect(a).toMatchObject({ action: 'click_text' });
    expect((a as { text: string }).text.length).toBe(200);
    expect((a as { reason: string }).reason.length).toBe(300);
  });
});
