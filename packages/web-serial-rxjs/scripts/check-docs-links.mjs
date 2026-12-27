import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUIDE_PAGE_PATHS } from './docs-paths.mjs';
import { EXAMPLE_SLUGS } from './examples-portal.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const docsRoot = join(__dirname, '../../../docs');
const examplesRoot = join(docsRoot, 'examples');
const guideSourceRoot = join(__dirname, '../docs/guide');
const GUIDE_LOCALES = ['en', 'ja'];

/** Built portal example apps under docs/examples/; pending set is empty after #359. */
const BUILT_EXAMPLE_SLUGS = new Set(['angular', 'react', 'svelte', 'vanilla-js', 'vanilla-ts', 'vue']);
const PENDING_EXAMPLE_SLUGS = EXAMPLE_SLUGS.filter((slug) => !BUILT_EXAMPLE_SLUGS.has(slug));
const PENDING_EXAMPLE_HREFS = new Set(
  PENDING_EXAMPLE_SLUGS.flatMap((slug) => [slug, `${slug}/`]),
);

function collectHtmlFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectHtmlFiles(fullPath));
      continue;
    }
    if (entry.endsWith('.html')) {
      files.push(fullPath);
    }
  }
  return files;
}

function collectMarkdownRelPaths(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const relPath = prefix ? `${prefix}/${entry}` : entry;
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectMarkdownRelPaths(fullPath, relPath));
      continue;
    }
    if (entry.endsWith('.md')) {
      files.push(relPath);
    }
  }
  return files;
}

function markdownRelPathToGuidePagePath(relPath) {
  return relPath.replace(/\.md$/, '.html');
}

function checkGuidePagePathCoverage() {
  const expected = new Set(GUIDE_PAGE_PATHS);
  const mismatches = [];

  for (const locale of GUIDE_LOCALES) {
    const localeRoot = join(guideSourceRoot, locale);
    const actual = new Set(
      collectMarkdownRelPaths(localeRoot).map(markdownRelPathToGuidePagePath),
    );

    for (const pagePath of actual) {
      if (!expected.has(pagePath)) {
        mismatches.push({
          locale,
          pagePath,
          reason: 'Guide Markdown exists but GUIDE_PAGE_PATHS is missing it',
        });
      }
    }

    for (const pagePath of expected) {
      if (!actual.has(pagePath)) {
        mismatches.push({
          locale,
          pagePath,
          reason: 'GUIDE_PAGE_PATHS lists a page with no Guide Markdown',
        });
      }
    }
  }

  if (mismatches.length > 0) {
    console.error('Guide Markdown files and GUIDE_PAGE_PATHS are out of sync:');
    for (const item of mismatches) {
      console.error(`  ${item.locale}/${item.pagePath}: ${item.reason}`);
    }
    process.exit(1);
  }

  console.log(
    `Checked GUIDE_PAGE_PATHS against Guide Markdown in ${GUIDE_LOCALES.length} locales.`,
  );
}

checkGuidePagePathCoverage();

function extractHrefs(html) {
  const hrefs = [];
  const regex = /href="([^"]+)"/g;
  let match;
  while ((match = regex.exec(html)) !== null) {
    hrefs.push(match[1]);
  }
  return hrefs;
}

function isExternalHref(href) {
  return (
    href.startsWith('http://') ||
    href.startsWith('https://') ||
    href.startsWith('mailto:') ||
    href.startsWith('tel:') ||
    href.startsWith('javascript:') ||
    // Portal / site-root paths (e.g. Angular <base href="/web-serial-rxjs/...">)
    href.startsWith('/')
  );
}

function isUnderExamples(htmlFile) {
  const rel = relative(examplesRoot, htmlFile);
  return rel !== '' && !rel.startsWith(`..`);
}

function isPendingExampleHref(htmlFile, href) {
  if (!isUnderExamples(htmlFile)) {
    return false;
  }
  const [pathPart] = href.split('#');
  return PENDING_EXAMPLE_HREFS.has(pathPart);
}

const htmlFiles = collectHtmlFiles(docsRoot);
const broken = [];

for (const htmlFile of htmlFiles) {
  const html = readFileSync(htmlFile, 'utf8');
  const fileDir = dirname(htmlFile);

  for (const href of extractHrefs(html)) {
    if (!href || href.startsWith('#') || isExternalHref(href)) {
      continue;
    }

    if (isPendingExampleHref(htmlFile, href)) {
      continue;
    }

    const [pathPart] = href.split('#');
    const target = resolve(fileDir, pathPart);

    if (!existsSync(target)) {
      broken.push({
        source: htmlFile,
        href,
        resolved: target,
      });
    }
  }
}

if (broken.length > 0) {
  console.error('Broken internal documentation links:');
  for (const item of broken) {
    console.error(`  ${item.source}`);
    console.error(`    href: ${item.href}`);
    console.error(`    resolved: ${item.resolved}`);
  }
  process.exit(1);
}

console.log(`Checked internal links in ${htmlFiles.length} HTML files.`);
