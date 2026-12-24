/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';
import { ElementPicker } from '../src/content/picker.js';

function installRuntimeMock(): { sent: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = [];
  const g = globalThis as unknown as { chrome?: unknown };
  g.chrome = {
    runtime: {
      sendMessage: (message: Record<string, unknown>) => {
        sent.push(message);
        return Promise.resolve({ ok: true });
      },
      lastError: undefined,
    },
  };
  return { sent };
}

describe('ElementPicker cancel', () => {
  it('Escape cancels and tells the background to clear the pending target', async () => {
    const { sent } = installRuntimeMock();
    document.body.innerHTML = '<main><p id="x">hello</p></main>';
    const onCancel = vi.fn();
    const picker = new ElementPicker({ onPick: vi.fn(), onCancel });
    picker.start();
    expect(picker.active).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // sendToBackground resolves via the runtime promise; flush microtasks.
    await Promise.resolve();
    await Promise.resolve();

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(picker.active).toBe(false);
    expect(sent.some((m) => m.type === 'AWM_PICK_CANCELLED')).toBe(true);
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('shows picker instructions naming Esc on start', () => {
    installRuntimeMock();
    document.body.innerHTML = '<main><p id="z">hello</p></main>';
    const picker = new ElementPicker({ onPick: vi.fn(), onCancel: vi.fn() });
    picker.start();
    const label = document.getElementById('awm-picker-label');
    expect(label?.textContent).toContain('Esc');
    picker.stop();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('scroll clears the stale hover so a later click picks the live target', () => {
    installRuntimeMock();
    document.body.innerHTML = '<main><p id="a">A</p><p id="b">B</p></main>';
    const onPick = vi.fn();
    const picker = new ElementPicker({ onPick, onCancel: vi.fn() });
    picker.start();
    const a = document.getElementById('a');
    const b = document.getElementById('b');
    // Hover element A so it becomes the picker's current target.
    a?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    // Scrolling must drop that hover: the next click resolves the live target.
    window.dispatchEvent(new Event('scroll'));
    b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0].text).toBe('B');
    expect(onPick.mock.calls[0][0].tag).toBe('p');
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('right-click cancels the same way', async () => {
    const { sent } = installRuntimeMock();
    document.body.innerHTML = '<main><p id="y">hello</p></main>';
    const onCancel = vi.fn();
    const picker = new ElementPicker({ onPick: vi.fn(), onCancel });
    picker.start();
    window.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'AWM_PICK_CANCELLED')).toBe(true);
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });
});
