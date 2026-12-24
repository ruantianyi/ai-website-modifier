#!/usr/bin/env node
/**
 * AI Website Modifier — build output smoke test (no dependencies, node >= 18).
 *
 * Validates a built extension directory:
 *   1. manifest.json exists, is valid JSON + MV3, version matches package.json
 *      and the matching src/manifest.<browser>.json source.
 *   2. Every JS/CSS file the manifest references exists and is non-empty.
 *   3. Built JS contains no remote-code vectors (remote imports fail; eval warns).
 *   4. Popup/options sources exist; built popup/options HTML is validated when
 *      the build emits it (warning otherwise — the current build emits
 *      background + content only).
 *   5. Declarative rulesets are valid JSON with unique numeric ids and a sane
 *      DNR shape (src/adblock/rules.json + any *.json ruleset copied to dist).
 *
 * Usage:
 *   node scripts/smoke.mjs [--dir=dist] [--browser=chrome|firefox]
 *
 * Exit code: 0 when every FAIL-able check passes, 1 otherwise.
 * Warnings never fail the run; they are printed as WARN lines.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? 'true'] : ['_', a];
  }),
);

const browser = args.browser === 'firefox' ? 'firefox' : 'chrome';
const dir = path.resolve(root, args.dir ?? (browser === 'firefox' ? 'dist-firefox' : 'dist'));

let failures = 0;
let warnings = 0;

function pass(name) {
  console.log(`PASS  ${name}`);
}

function fail(name, detail) {
  failures++;
  console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

function warn(name, detail) {
  warnings++;
  console.log(`WARN  ${name}${detail ? ` — ${detail}` : ''}`);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/* ------------------------------------------------------------------ */
/* 1. manifest                                                           */
/* ------------------------------------------------------------------ */

function checkManifest() {
  const name = 'manifest.json exists and is valid MV3';
  if (!fs.existsSync(dir)) {
    fail(name, `build directory missing: ${path.relative(root, dir)} (run the build first)`);
    return null;
  }
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    fail(name, 'manifest.json missing from build output');
    return null;
  }
  let manifest;
  try {
    manifest = readJson(manifestFile);
  } catch (error) {
    fail(name, `manifest.json is not valid JSON: ${error.message}`);
    return null;
  }
  if (manifest.manifest_version !== 3) {
    fail(name, `manifest_version is ${manifest.manifest_version}, expected 3`);
    return null;
  }
  if (!manifest.name || !manifest.version) {
    fail(name, 'manifest.json is missing name/version');
    return null;
  }

  // Version must match package.json and the per-browser source manifest.
  const pkg = readJson(path.join(root, 'package.json'));
  if (manifest.version !== pkg.version) {
    fail(name, `manifest version ${manifest.version} != package.json ${pkg.version}`);
    return null;
  }
  const sourceFile = path.join(root, `src/manifest.${browser}.json`);
  if (fs.existsSync(sourceFile)) {
    const source = readJson(sourceFile);
    for (const key of ['manifest_version', 'name', 'version']) {
      if (manifest[key] !== source[key]) {
        fail(name, `manifest.json ${key} differs from src/manifest.${browser}.json`);
        return null;
      }
    }
  } else {
    warn('source manifest check', `src/manifest.${browser}.json not found`);
  }
  pass(`${name} (${manifest.name} ${manifest.version})`);
  return manifest;
}

/* ------------------------------------------------------------------ */
/* 2. manifest-referenced files exist                                    */
/* ------------------------------------------------------------------ */

function referencedFiles(manifest) {
  const files = new Set();
  const bg = manifest.background ?? {};
  if (typeof bg.service_worker === 'string') files.add(bg.service_worker);
  for (const script of bg.scripts ?? []) files.add(script);
  for (const cs of manifest.content_scripts ?? []) {
    for (const js of cs.js ?? []) files.add(js);
    for (const css of cs.css ?? []) files.add(css);
  }
  for (const page of [manifest.action?.default_popup, manifest.options_page, manifest.options_ui?.page]) {
    if (typeof page === 'string') files.add(page);
  }
  for (const resource of manifest.web_accessible_resources ?? []) {
    for (const r of resource.resources ?? []) {
      if (typeof r === 'string' && !r.includes('*')) files.add(r);
    }
  }
  return [...files];
}

function checkReferencedFiles(manifest) {
  const files = referencedFiles(manifest);
  if (files.length === 0) {
    warn('manifest references', 'manifest references no js/css files');
    return;
  }
  for (const file of files) {
    const abs = path.join(dir, file);
    if (!fs.existsSync(abs)) {
      fail(`referenced file ${file}`, 'missing from build output');
    } else if (fs.statSync(abs).size === 0) {
      fail(`referenced file ${file}`, 'is empty');
    } else {
      pass(`referenced file ${file} (${fs.statSync(abs).size} bytes)`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 3. no remote code in built JS                                         */
/* ------------------------------------------------------------------ */

const REMOTE_IMPORT_RES = [
  /import\s*\(\s*['"]https?:/i,
  /from\s+['"]https?:/i,
  /importScripts\s*\(\s*['"]https?:/i,
];

function checkBuiltJs(manifest) {
  const jsFiles = referencedFiles(manifest).filter((f) => f.endsWith('.js'));
  if (jsFiles.length === 0) {
    warn('built JS scan', 'no referenced .js files to scan');
    return;
  }
  for (const file of jsFiles) {
    const abs = path.join(dir, file);
    if (!fs.existsSync(abs)) continue; // already reported above
    const code = fs.readFileSync(abs, 'utf8');
    const remote = REMOTE_IMPORT_RES.filter((re) => re.test(code));
    if (remote.length > 0) {
      fail(`remote code in ${file}`, 'built JS imports http(s) modules — MV3 forbids remote code');
    } else {
      pass(`no remote imports in ${file}`);
    }
    // The safety scanner itself mentions eval in one detection regex and one
    // finding string — strip those known-good literals before flagging calls.
    const withoutScannerPattern = code
      .replace(/\/\\beval\\s\*\\\(\//g, '')
      .replace(/eval\(\) executes arbitrary code/g, '');
    if (/\beval\s*\(/.test(withoutScannerPattern)) {
      warn(`eval() in ${file}`, 'review: eval is an MV3 review red flag');
    } else {
      pass(`no eval() in ${file}`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 4. popup / options                                                    */
/* ------------------------------------------------------------------ */

function checkPopupOptions() {
  for (const surface of ['popup', 'options']) {
    const html = path.join(root, `src/${surface}.html`);
    const entry = path.join(root, `src/${surface}/main.tsx`);
    if (!fs.existsSync(html) || !fs.existsSync(entry)) {
      fail(`${surface} sources`, `src/${surface}.html + src/${surface}/main.tsx must both exist`);
      continue;
    }
    pass(`${surface} sources exist`);
    const built = [`${surface}.html`, `${surface}/index.html`]
      .map((p) => path.join(dir, p))
      .find((p) => fs.existsSync(p));
    if (!built) {
      warn(
        `${surface} build output`,
        `no ${surface} HTML in ${path.relative(root, dir)} — current build emits background + content only`,
      );
    } else if (fs.statSync(built).size === 0) {
      fail(`${surface} build output`, `${path.relative(root, built)} is empty`);
    } else {
      pass(`${surface} built (${path.relative(root, built)})`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 5. rulesets                                                           */
/* ------------------------------------------------------------------ */

function checkRuleset(file, label) {
  let rules;
  try {
    rules = readJson(file);
  } catch (error) {
    fail(label, `invalid JSON: ${error.message}`);
    return;
  }
  if (!Array.isArray(rules)) {
    fail(label, 'top level must be an array');
    return;
  }
  if (rules.length === 0) {
    warn(label, 'ruleset is empty');
    return;
  }
  const ids = new Set();
  for (const [i, rule] of rules.entries()) {
    const where = `${label}[${i}]`;
    if (typeof rule.id !== 'number' || !Number.isInteger(rule.id)) {
      fail(where, 'id must be an integer');
      return;
    }
    if (ids.has(rule.id)) {
      fail(where, `duplicate id ${rule.id}`);
      return;
    }
    ids.add(rule.id);
    if (typeof rule.action?.type !== 'string') {
      fail(where, 'action.type must be a string');
      return;
    }
    if (typeof rule.condition?.urlFilter !== 'string') {
      fail(where, 'condition.urlFilter must be a string');
      return;
    }
  }
  pass(`${label} (${rules.length} rules, ids unique)`);
}

function checkRulesets() {
  for (const file of ['rules-light.json', 'rules-aggressive.json', 'rules-trackers.json']) {
    const source = path.join(root, 'src/adblock', file);
    if (!fs.existsSync(source)) {
      fail(`src/adblock/${file}`, 'missing');
    } else {
      checkRuleset(source, `src/adblock/${file}`);
    }
  }
  // Any ruleset-shaped JSON copied into the build output gets the same validation.
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.json') || entry === 'manifest.json') continue;
      const abs = path.join(dir, entry);
      let parsed;
      try {
        parsed = readJson(abs);
      } catch {
        continue; // not JSON-shaped; ignore (other checks own real JSON files)
      }
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0]?.condition?.urlFilter === 'string') {
        checkRuleset(abs, `${path.relative(root, dir)}/${entry}`);
      }
    }
  }
}

/* ------------------------------------------------------------------ */

console.log(`smoke: browser=${browser} dir=${path.relative(root, dir) || '.'}`);
const manifest = checkManifest();
if (manifest) {
  checkReferencedFiles(manifest);
  checkBuiltJs(manifest);
}
checkPopupOptions();
if (browser === 'chrome') {
  const sidepanel = path.join(dir, 'sidepanel.html');
  if (!fs.existsSync(sidepanel)) {
    fail('sidepanel build output', `no sidepanel.html in ${path.relative(root, dir)}`);
  } else if (fs.statSync(sidepanel).size === 0) {
    fail('sidepanel build output', `${path.relative(root, sidepanel)} is empty`);
  } else {
    pass(`sidepanel built (${path.relative(root, sidepanel)})`);
  }
}
checkRulesets();
console.log(`smoke: ${failures} failure(s), ${warnings} warning(s)`);
process.exit(failures === 0 ? 0 : 1);
