import { describe, expect, it } from 'vitest';
import type { BreakageFinding } from '../src/safety/checker.js';
import {
  applyAutofixPlan,
  attributeFindingsToRules,
  planAutofix,
  selectorOverlaps,
  stripHidingDeclarations,
} from '../src/safety/autofix.js';
import { listRules, loadDomainRules, upsertRule } from '../src/storage/rules.js';
import { listVersions } from '../src/storage/versions.js';

function finding(overrides: Partial<BreakageFinding> = {}): BreakageFinding {
  return {
    ruleId: 'auth-hidden',
    category: 'auth',
    severity: 'broken',
    selector: '#login-form',
    impact: 'Login/auth element hidden.',
    evidence: 'display: none',
    totalAffected: 1,
    ...overrides,
  };
}

describe('selectorOverlaps', () => {
  it('matches identical, nested, and token-shared selectors', () => {
    expect(selectorOverlaps('.login', '.login')).toBe(true);
    expect(selectorOverlaps('form#login-form', '#login-form')).toBe(true);
    expect(selectorOverlaps('#login-form', 'form#login-form')).toBe(true);
    expect(selectorOverlaps('.login-btn', '#login-form .login-btn')).toBe(true);
    expect(selectorOverlaps('.footer', '#login-form')).toBe(false);
    expect(selectorOverlaps('', '#x')).toBe(false);
  });

  it('ignores generic tag tokens', () => {
    expect(selectorOverlaps('div', 'span')).toBe(false);
    expect(selectorOverlaps('div.sidebar', 'div.footer')).toBe(false);
  });
});

describe('stripHidingDeclarations', () => {
  it('removes hiding declarations from implicated rules only', () => {
    const css = '.login { display: none; color: red; }\n.other { color: blue; }';
    const { css: out, removed } = stripHidingDeclarations(css, ['#login']);
    expect(out).toContain('color: red');
    expect(out).toContain('.other');
    expect(out).not.toMatch(/display\s*:\s*none/);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toContain('.login');
  });

  it('drops rules emptied by stripping', () => {
    const { css: out, removed } = stripHidingDeclarations('.login { visibility: hidden; }', ['.login']);
    expect(out.trim()).toBe('');
    expect(removed.some((r) => r.includes('Dropped emptied'))).toBe(true);
  });

  it('strips inside @media and keeps other at-rules verbatim', () => {
    const css =
      '@media (max-width: 1px) { .login { display: none; color: red; } }' +
      '@font-face { font-family: x; src: url(y); }';
    const { css: out, removed } = stripHidingDeclarations(css, ['.login']);
    expect(out).not.toMatch(/display\s*:\s*none/);
    expect(out).toContain('color: red');
    expect(out).toContain('@font-face');
    expect(removed.length).toBeGreaterThan(0);
  });

  it('leaves border-width alone and strips pointer-events', () => {
    const css = '.box { border-width: 0; pointer-events: none; }';
    const { css: out, removed } = stripHidingDeclarations(css, ['.box']);
    expect(out).toContain('border-width: 0');
    expect(out).not.toContain('pointer-events');
    expect(removed).toHaveLength(1);
  });

  it('is a no-op for empty css or no implicated selectors', () => {
    expect(stripHidingDeclarations('', ['.a']).removed).toEqual([]);
    expect(stripHidingDeclarations('.a{display:none}', []).css).toBe('.a{display:none}');
  });
});

describe('attributeFindingsToRules', () => {
  it('attributes by selector overlap and skips disabled rules', async () => {
    const domain = 'autofix-attr.example.com';
    const hiding = await upsertRule(domain, { name: 'hider', css: '#login-form { display: none; }' });
    const other = await upsertRule(domain, { name: 'footer', css: '.footer { color: gray; }' });
    const disabled = await upsertRule(domain, {
      name: 'off',
      css: '#login-form { color: red; }',
      enabled: false,
    });
    const rules = await loadDomainRules(domain);

    const attr = attributeFindingsToRules([finding()], rules.rules);
    expect([...attr.keys()]).toEqual([hiding.id]);
    expect(attr.get(hiding.id)).toHaveLength(1);
    expect(attr.has(other.id)).toBe(false);
    expect(attr.has(disabled.id)).toBe(false);
  });
});

describe('planAutofix', () => {
  it('prefers stripping over disabling when hiding declarations exist', async () => {
    const domain = 'autofix-plan-strip.example.com';
    await upsertRule(domain, { name: 'theme', css: '#login-form { display: none; color: red; }' });
    const rules = await loadDomainRules(domain);

    const plan = planAutofix([finding()], rules, `https://${domain}/login`);
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0].type).toBe('strip-declarations');
    expect(plan.actions[0].stripped?.length).toBe(1);
    expect(plan.breakingCount).toBe(1);
  });

  it('disables rules that match breakage without strippable declarations', async () => {
    const domain = 'autofix-plan-disable.example.com';
    await upsertRule(domain, { name: 'anim', css: '#login-form { animation: wobble 1s; }' });
    const rules = await loadDomainRules(domain);

    const plan = planAutofix([finding()], rules, `https://${domain}/`);
    expect(plan.actions.map((a) => a.type)).toEqual(['disable-rule']);
  });

  it('reports (changes nothing) for unattributed and degraded-only findings', async () => {
    const domain = 'autofix-plan-report.example.com';
    await upsertRule(domain, { name: 'footer', css: '.footer { color: gray; }' });
    const rules = await loadDomainRules(domain);

    const plan = planAutofix([finding()], rules, `https://${domain}/`);
    expect(plan.actions.map((a) => a.type)).toEqual(['report-only']);

    const degradedOnly = planAutofix(
      [finding({ ruleId: 'button-unclickable', category: 'button', severity: 'degraded', selector: '.btn' })],
      rules,
      `https://${domain}/`,
    );
    expect(degradedOnly.actions.map((a) => a.type)).toEqual(['report-only']);
    expect(degradedOnly.breakingCount).toBe(0);
  });

  it('escalates widespread breakage to restore-version', async () => {
    const domain = 'autofix-plan-restore.example.com';
    const ids = ['.a', '.b', '.c'];
    for (const [i, sel] of ids.entries()) {
      await upsertRule(domain, { name: `r${i}`, css: `${sel} { display: none; }` });
    }
    const rules = await loadDomainRules(domain);
    const findings = [
      finding({ selector: '.a', ruleId: 'auth-hidden' }),
      finding({ selector: '.a input', ruleId: 'auth-unclickable' }),
      finding({ selector: '.b', ruleId: 'checkout-hidden' }),
      finding({ selector: '.b button', ruleId: 'checkout-unclickable' }),
      finding({ selector: '.c video', ruleId: 'media-hidden' }),
      finding({ selector: '.c', ruleId: 'media-hidden' }),
    ];
    const plan = planAutofix(findings, rules, `https://${domain}/`);
    expect(plan.actions.map((a) => a.type)).toEqual(['restore-version']);
  });

  it('returns an empty plan when there are no findings', async () => {
    const rules = await loadDomainRules('autofix-plan-empty.example.com');
    const plan = planAutofix([], rules, 'https://example.com/');
    expect(plan.actions).toEqual([]);
    expect(plan.summary).toContain('nothing to fix');
  });
});

describe('applyAutofixPlan', () => {
  it('strips, snapshots, and stays undoable end to end', async () => {
    const domain = 'autofix-apply.example.com';
    await upsertRule(domain, { name: 'theme', css: '#login-form { display: none; color: red; }' });

    const plan = planAutofix([finding()], await loadDomainRules(domain), `https://${domain}/login`);
    const results = await applyAutofixPlan(domain, plan);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);

    const rules = await listRules(domain);
    expect(rules[0].css).toContain('color: red');
    expect(rules[0].css).not.toMatch(/display\s*:\s*none/);
    expect(rules[0].enabled).toBe(true);

    const versions = await listVersions(domain);
    expect(versions[0].label).toBe('Before safety autofix');
    expect(versions[0].snapshot.rules[0].css).toMatch(/display\s*:\s*none/);
  });

  it('disables rules and restores versions', async () => {
    const domain = 'autofix-apply-2.example.com';
    await upsertRule(domain, { name: 'anim', css: '#login-form { animation: x 1s; }' });
    const disablePlan = planAutofix([finding()], await loadDomainRules(domain), `https://${domain}/`);
    const disabled = await applyAutofixPlan(domain, disablePlan);
    expect(disabled[0].ok).toBe(true);
    expect((await listRules(domain))[0].enabled).toBe(false);

    const restorePlan = planAutofix([], await loadDomainRules(domain), `https://${domain}/`);
    restorePlan.actions.push({
      type: 'restore-version',
      findingRuleIds: ['auth-hidden'],
      findingSelectors: ['#login-form'],
      reason: 'manual restore test',
    });
    const restored = await applyAutofixPlan(domain, restorePlan);
    expect(restored[0].ok).toBe(true);
    expect(restored[0].action.versionId).toBeTruthy();
  });

  it('restore-version restores the pre-existing version, not the just-pushed broken snapshot', async () => {
    const domain = 'autofix-apply-restore.example.com';
    const rule = await upsertRule(domain, { name: 'theme', css: '.good { color: green; }' });
    const { pushVersion } = await import('../src/storage/versions.js');
    const good = await pushVersion(domain, 'Good version', 'manual');
    await upsertRule(domain, {
      id: rule.id,
      name: 'theme',
      css: '.good { display: none; } .broken { color: red; }',
    });

    const plan = planAutofix([], await loadDomainRules(domain), `https://${domain}/`);
    plan.actions.push({
      type: 'restore-version',
      findingRuleIds: ['auth-hidden'],
      findingSelectors: ['.good'],
      reason: 'manual restore test',
    });
    const results = await applyAutofixPlan(domain, plan);
    expect(results[0].ok).toBe(true);
    expect(results[0].action.versionId).toBe(good.id);
    const rules = await listRules(domain);
    expect(rules[0].css).toContain('color: green');
    expect(rules[0].css).not.toContain('.broken');
  });

  it('leaves storage untouched when the safety snapshot fails', async () => {
    const domain = 'autofix-apply-abort.example.com';
    const rule = await upsertRule(domain, { name: 'r', css: '#login-form { display: none; }' });
    const plan = planAutofix([finding()], await loadDomainRules(domain), `https://${domain}/`);
    const before = (await loadDomainRules(domain)).rules[0].css;

    const failing = {
      ...(await import('../src/safety/autofix.js')).defaultAutofixDeps,
      pushVersion: () => Promise.reject(new Error('quota exceeded')),
    };
    const results = await applyAutofixPlan(domain, plan, failing);
    expect(results[0].ok).toBe(false);
    expect(results[0].detail).toContain('Aborted');
    expect((await loadDomainRules(domain)).rules[0].css).toBe(before);
    expect((await listRules(domain)).find((r) => r.id === rule.id)?.enabled).toBe(true);
  });
});
