import { describe, expect, it } from 'vitest';
import { healFromReport, setRegenerateHandler } from '../src/heal/runner.js';
import { setHealSettings } from '../src/heal/settings.js';
import { listRules, resolveCss, loadDomainRules, upsertRule } from '../src/storage/rules.js';
import { listVersions } from '../src/storage/versions.js';

describe('heal runner rule replacement', () => {
  it('replaces old rules instead of appending duplicates on repeated heals', async () => {
    const domain = 'heal-runner.example.com';
    await setHealSettings({ enabled: true, action: 'reapply', cadence: 'every-visit', notify: false });
    await upsertRule(domain, { name: 'old-a', css: '.stale-a { color: red; }' });
    await upsertRule(domain, { name: 'old-b', css: '.stale-b { color: blue; }' });

    let generation = 0;
    setRegenerateHandler(async () => {
      generation += 1;
      return { css: `.fresh-${generation} { color: green; }`, label: `heal ${generation}` };
    });

    const first = await healFromReport({ url: `https://${domain}/page` });
    expect(first.status).toBe('healed');
    let rules = await listRules(domain);
    expect(rules).toHaveLength(1);
    expect(rules[0].css).toContain('.fresh-1');
    expect(resolveCss(await loadDomainRules(domain), `https://${domain}/page`)).not.toContain('stale');

    const second = await healFromReport({ url: `https://${domain}/page` });
    expect(second.status).toBe('healed');
    rules = await listRules(domain);
    expect(rules).toHaveLength(1);
    expect(rules[0].css).toContain('.fresh-2');
    expect(rules[0].css).not.toContain('.fresh-1');

    // The pre-heal states remain recoverable from version history.
    const labels = (await listVersions(domain)).map((v) => v.label);
    expect(labels.some((l) => l.startsWith('Before auto-heal'))).toBe(true);
  });
});
