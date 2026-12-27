/**
 * Walk the published declaration graph from `dist/index.d.ts`.
 *
 * Public types re-export a few internal modules (`line-buffer`, branded
 * numbers, packaged Web Serial dictionaries). Those reachable `.d.ts` files
 * must stay in the tarball. Unreachable internals and every `.d.ts.map` can
 * be dropped (Issue #695).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const FROM_SPECIFIER_RE = /\bfrom\s+['"]([^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT_RE = /\bimport\s+['"]([^'"]+)['"]/g;

/**
 * @param {string} distRoot
 * @returns {string[]}
 */
export function listDeclarationFiles(distRoot) {
  return readdirSync(distRoot, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.d.ts'))
    .map((entry) => entry.split(sep).join('/'))
    .sort();
}

/**
 * @param {string} distRoot
 * @returns {string[]}
 */
export function listDeclarationMapFiles(distRoot) {
  return readdirSync(distRoot, { recursive: true, encoding: 'utf8' })
    .filter((entry) => entry.endsWith('.d.ts.map'))
    .map((entry) => entry.split(sep).join('/'))
    .sort();
}

/**
 * @param {string} fromFile
 * @param {string} specifier
 * @returns {string | null}
 */
export function resolveDeclarationSpecifier(fromFile, specifier) {
  if (!specifier.startsWith('.')) {
    return null;
  }

  const base = resolve(dirname(fromFile), specifier);
  const candidates = [];

  if (base.endsWith('.d.ts')) {
    candidates.push(base);
  } else if (base.endsWith('.js')) {
    candidates.push(`${base.slice(0, -3)}.d.ts`);
  } else {
    candidates.push(`${base}.d.ts`, join(base, 'index.d.ts'), base);
  }

  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return null;
}

/**
 * @param {string} source
 * @returns {string[]}
 */
export function collectRelativeDeclarationSpecifiers(source) {
  const specifiers = new Set();

  for (const match of source.matchAll(FROM_SPECIFIER_RE)) {
    const specifier = match[1];
    if (specifier?.startsWith('.')) {
      specifiers.add(specifier);
    }
  }

  for (const match of source.matchAll(SIDE_EFFECT_IMPORT_RE)) {
    const specifier = match[1];
    if (specifier?.startsWith('.')) {
      specifiers.add(specifier);
    }
  }

  return [...specifiers];
}

/**
 * @param {string} distRoot
 * @returns {{ reachable: Set<string>, missing: string[] }}
 */
export function collectReachableDeclarations(distRoot) {
  const entry = join(distRoot, 'index.d.ts');
  const reachable = new Set();
  const missing = [];
  const queue = [entry];

  if (!existsSync(entry)) {
    missing.push('index.d.ts');
    return { reachable, missing };
  }

  while (queue.length > 0) {
    const current = queue.pop();
    if (!current || reachable.has(current)) {
      continue;
    }

    reachable.add(current);
    const source = readFileSync(current, 'utf8');

    for (const specifier of collectRelativeDeclarationSpecifiers(source)) {
      const resolved = resolveDeclarationSpecifier(current, specifier);
      if (!resolved) {
        missing.push(
          `${relative(distRoot, current).split(sep).join('/')} -> ${specifier}`,
        );
        continue;
      }

      if (!reachable.has(resolved)) {
        queue.push(resolved);
      }
    }
  }

  return { reachable, missing };
}

/**
 * @param {string} distRoot
 * @param {Set<string>} reachable
 * @returns {string[]}
 */
export function listUnreachableDeclarationFiles(distRoot, reachable) {
  return listDeclarationFiles(distRoot).filter(
    (relativePath) => !reachable.has(join(distRoot, relativePath)),
  );
}
