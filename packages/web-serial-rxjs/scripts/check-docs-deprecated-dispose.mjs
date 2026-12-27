import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const guideRoot = join(__dirname, '../docs/guide');

/**
 * Historical migration guides record the contract of that release.
 * They mention dispose$() as it existed then, without a v5 deprecation label.
 */
const HISTORICAL_MIGRATION_FILES = new Set([
  'ja/migration-v2.md',
  'en/migration-v2.md',
  'ja/migration-v3.md',
  'en/migration-v3.md',
  'ja/migration-v4.md',
  'en/migration-v4.md',
]);

const DISPOSE_DOLLAR = /dispose\$/;
const DEPRECATED_MARKER = /非推奨|deprecated/i;
const NEARBY_LINE_RADIUS = 2;

function collectMarkdownFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectMarkdownFiles(fullPath));
      continue;
    }
    if (entry.endsWith('.md')) {
      files.push(fullPath);
    }
  }
  return files;
}

function isAllowlisted(relPath) {
  const normalized = relPath.replaceAll('\\', '/');
  if (normalized.includes('/archive/') || normalized.startsWith('archive/')) {
    return true;
  }
  // migration-v5 explains that dispose$() remains and is deprecated.
  if (normalized.endsWith('/migration-v5.md') || normalized === 'migration-v5.md') {
    return true;
  }
  return HISTORICAL_MIGRATION_FILES.has(normalized);
}

function nearbyHasDeprecatedMarker(lines, index) {
  const start = Math.max(0, index - NEARBY_LINE_RADIUS);
  const end = Math.min(lines.length - 1, index + NEARBY_LINE_RADIUS);
  for (let i = start; i <= end; i += 1) {
    if (DEPRECATED_MARKER.test(lines[i])) {
      return true;
    }
  }
  return false;
}

const markdownFiles = collectMarkdownFiles(guideRoot);
const violations = [];

for (const filePath of markdownFiles) {
  const relPath = relative(guideRoot, filePath);
  if (isAllowlisted(relPath)) {
    continue;
  }

  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!DISPOSE_DOLLAR.test(line)) {
      continue;
    }
    if (DEPRECATED_MARKER.test(line) || nearbyHasDeprecatedMarker(lines, index)) {
      continue;
    }
    violations.push({
      file: relPath,
      line: index + 1,
      text: line.trim(),
    });
  }
}

if (violations.length > 0) {
  console.error(
    'Guide mentions of dispose$ must include 非推奨 or deprecated nearby:',
  );
  for (const item of violations) {
    console.error(`  ${item.file}:${item.line}: ${item.text}`);
  }
  process.exit(1);
}

console.log(
  `Checked dispose$ deprecation markers in ${markdownFiles.length} Guide Markdown files.`,
);
