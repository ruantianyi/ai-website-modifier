import { afterEach, describe, expect, it } from 'vitest';
import { applyMode, emergencyDisable, listEnabledRulesets } from '../src/adblock/dynamic.js';

const KNOWN = ['restyle_blocklist_light', 'restyle_blocklist_aggressive', 'restyle_blocklist_trackers'];

function installFakeChrome(): { enabled: Set<string> } {
  const enabled = new Set<string>(['restyle_blocklist_light']);
  const g = globalThis as unknown as { chrome?: unknown };
  g.chrome = {
    declarativeNetRequest: {
      updateDynamicRules: async () => undefined,
      getDynamicRules: async () => [],
      updateEnabledRulesets: async (o: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }) => {
        for (const id of [...(o.enableRulesetIds ?? []), ...(o.disableRulesetIds ?? [])]) {
          if (!KNOWN.includes(id)) throw new Error(`Invalid ruleset id: ${id}`);
        }
        for (const id of o.enableRulesetIds ?? []) enabled.add(id);
        for (const id of o.disableRulesetIds ?? []) enabled.delete(id);
      },
      getEnabledRulesets: async () => [...enabled],
    },
  };
  return { enabled };
}

afterEach(() => {
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

describe('adblock dynamic ruleset switching', () => {
  it('only touches ruleset ids declared in the manifest', async () => {
    installFakeChrome();
    await applyMode('aggressive');
    expect(await listEnabledRulesets()).toContain('restyle_blocklist_aggressive');
    await applyMode('light');
    const afterLight = await listEnabledRulesets();
    expect(afterLight).toContain('restyle_blocklist_light');
    expect(afterLight).not.toContain('restyle_blocklist_aggressive');
  });

  it('emergencyDisable turns every real ruleset off', async () => {
    installFakeChrome();
    await applyMode('aggressive');
    await emergencyDisable();
    expect(await listEnabledRulesets()).toEqual([]);
  });

  it('mode off turns every real ruleset off', async () => {
    installFakeChrome();
    await applyMode('aggressive');
    await applyMode('off');
    expect(await listEnabledRulesets()).toEqual([]);
  });
});
