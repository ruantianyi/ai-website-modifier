import { describe, expect, it } from 'vitest';
import { loadDomainRules, upsertRule } from '../src/storage/rules.js';
import {
  MAX_VERSIONS_PER_DOMAIN,
  clearVersions,
  deleteVersion,
  getVersion,
  listVersions,
  pushSnapshot,
  pushVersion,
  restoreVersion,
  undoLastChange,
} from '../src/storage/versions.js';

describe('version history', () => {
  it('pushes snapshots newest-first', async () => {
    const domain = 'versions-a.example.com';
    await upsertRule(domain, { name: 'r1', css: '.a{color:red}' });
    const first = await pushVersion(domain, 'state one', 'manual');
    await upsertRule(domain, { name: 'r2', css: '.b{color:blue}' });
    const second = await pushVersion(domain, 'state two', 'manual');

    const list = await listVersions(domain);
    expect(list.map((v) => v.id)).toEqual([second.id, first.id]);
    expect(list[0].label).toBe('state two');
    expect(list[0].snapshot.rules).toHaveLength(2);
    expect(list[1].snapshot.rules).toHaveLength(1);
    expect(second.cssBytes).toBeGreaterThan(0);
  });

  it('deep-copies snapshots so later edits cannot mutate history', async () => {
    const domain = 'versions-b.example.com';
    const rule = await upsertRule(domain, { name: 'r', css: '.a{color:red}' });
    const entry = await pushVersion(domain, 'before', 'manual');
    await upsertRule(domain, { id: rule.id, name: 'r', css: '.a{color:blue}' });

    const stored = await getVersion(domain, entry.id);
    expect(stored?.snapshot.rules[0].css).toBe('.a{color:red}');
  });

  it('caps history at MAX_VERSIONS_PER_DOMAIN', async () => {
    const domain = 'versions-cap.example.com';
    await upsertRule(domain, { name: 'r', css: '.a{}' });
    for (let i = 0; i < MAX_VERSIONS_PER_DOMAIN + 2; i++) {
      await pushVersion(domain, `v${i}`, 'manual');
    }
    const list = await listVersions(domain);
    expect(list).toHaveLength(MAX_VERSIONS_PER_DOMAIN);
    expect(list[0].label).toBe(`v${MAX_VERSIONS_PER_DOMAIN + 1}`);
  });

  it('restores a version and keeps a safety snapshot so restore is undoable', async () => {
    const domain = 'versions-restore.example.com';
    await upsertRule(domain, { name: 'r', css: '.good{}' });
    const good = await pushVersion(domain, 'good state', 'manual');
    const rule = (await loadDomainRules(domain)).rules[0];
    await upsertRule(domain, { id: rule.id, name: 'r', css: '.broken{display:none}' });

    const restored = await restoreVersion(domain, good.id);
    expect(restored.rules[0].css).toBe('.good{}');
    expect((await loadDomainRules(domain)).rules[0].css).toBe('.good{}');

    const list = await listVersions(domain);
    expect(list[0].source).toBe('restore');
    expect(list[0].label).toContain('Before restoring');
    expect(list[0].snapshot.rules[0].css).toBe('.broken{display:none}');
  });

  it('rejects unknown versions and unparseable domains', async () => {
    await expect(restoreVersion('versions-err.example.com', 'nope')).rejects.toThrow('unknown version');
    await expect(restoreVersion('://bad', 'v_1')).rejects.toThrow('unparseable domain');
  });

  it('undoes the last change via the newest version', async () => {
    const domain = 'versions-undo.example.com';
    expect(await undoLastChange(domain)).toBeUndefined();
    await upsertRule(domain, { name: 'r', css: '.one{}' });
    await pushSnapshot(domain, await loadDomainRules(domain), 'snap', 'manual');
    const rule = (await loadDomainRules(domain)).rules[0];
    await upsertRule(domain, { id: rule.id, name: 'r', css: '.two{}' });
    const undone = await undoLastChange(domain);
    expect(undone?.rules[0].css).toBe('.one{}');
  });

  it('deletes and clears versions', async () => {
    const domain = 'versions-del.example.com';
    await upsertRule(domain, { name: 'r', css: '.a{}' });
    const entry = await pushVersion(domain, 'x', 'manual');
    expect(await deleteVersion(domain, 'missing')).toBe(false);
    expect(await deleteVersion(domain, entry.id)).toBe(true);
    await pushVersion(domain, 'y', 'manual');
    await clearVersions(domain);
    expect(await listVersions(domain)).toEqual([]);
  });
});
