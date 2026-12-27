/**
 * Drop declaration files that the public `dist/index.d.ts` graph does not
 * reference, plus every `.d.ts.map` (Issue #695).
 *
 * Declaration maps point at unpublished `src/*.ts` files, so they are not
 * useful to package consumers. Reachable declarations stay so TypeScript
 * consumers can typecheck with `skipLibCheck: false`.
 */

import {
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectReachableDeclarations,
  listDeclarationFiles,
  listDeclarationMapFiles,
  listUnreachableDeclarationFiles,
} from './declaration-graph.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageRoot = join(__dirname, '..');
const distRoot = join(packageRoot, 'dist');

const SOURCE_MAPPING_URL_RE = /\n?\/\/# sourceMappingURL=.*\.d\.ts\.map\s*$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function removeEmptyDirectories(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      removeEmptyDirectories(full);
    }
  }

  if (dir !== distRoot && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!statSync(distRoot, { throwIfNoEntry: false })?.isDirectory()) {
  fail('dist/ is missing; run the library build before prune-declarations');
}

const { reachable, missing } = collectReachableDeclarations(distRoot);
if (missing.length > 0) {
  fail(
    [
      'Public declaration graph is missing referenced files:',
      ...missing.map((entry) => `  - ${entry}`),
    ].join('\n'),
  );
}

const unreachable = listUnreachableDeclarationFiles(distRoot, reachable);
for (const relativePath of unreachable) {
  rmSync(join(distRoot, relativePath), { force: true });
}

for (const relativePath of listDeclarationMapFiles(distRoot)) {
  rmSync(join(distRoot, relativePath), { force: true });
}

for (const relativePath of listDeclarationFiles(distRoot)) {
  const fullPath = join(distRoot, relativePath);
  const source = readFileSync(fullPath, 'utf8');
  const stripped = source.replace(SOURCE_MAPPING_URL_RE, '\n');
  if (stripped !== source) {
    writeFileSync(fullPath, stripped);
  }
}

removeEmptyDirectories(distRoot);

console.log(
  `Pruned ${unreachable.length} unreachable declaration file(s) and declaration maps.`,
);
