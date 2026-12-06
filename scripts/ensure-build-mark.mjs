#!/usr/bin/env node
// Ensures src/buildMark.ts exists for typecheck/tests without a full build.
// Never overwrites: real builds (scripts/build.mjs) always write a fresh mark.
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, 'src', 'buildMark.ts');
if (!existsSync(target)) {
  writeFileSync(
    target,
    '// PLACEHOLDER — replaced by scripts/build.mjs on every build.\n' +
      "export const BUILD_MARK = 'awm-dev-nobuild';\n",
  );
  console.log('buildMark placeholder written (npm run build stamps a real mark)');
}
