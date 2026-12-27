import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { GUIDE_NAV_SECTIONS, buildDocumentUrlMap } from './docs-paths.mjs';
import { extractHtmlTitle, injectSeoMetaTags } from './docs-theme.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const apiAssetsRoot = join(__dirname, '../../../docs/api/assets');
const apiRoot = join(__dirname, '../../../docs/api');
const docsRoot = join(__dirname, '../../../docs');
const guideSourceRoot = join(__dirname, '../docs/guide');

const urlMap = buildDocumentUrlMap();

function inflateCompressedPayload(filePath, globalName) {
  const original = readFileSync(filePath, 'utf8');
  const match = original.match(new RegExp(`window\\.${globalName} = "([^"]+)"`));
  if (!match) {
    return null;
  }
  return {
    original,
    payload: zlib.inflateSync(Buffer.from(match[1], 'base64')).toString('utf8'),
  };
}

function writeCompressedPayload(filePath, original, globalName, payload) {
  const compressed = zlib.deflateSync(Buffer.from(payload, 'utf8')).toString('base64');
  const next = original.replace(
    new RegExp(`window\\.${globalName} = "[^"]+"`),
    `window.${globalName} = "${compressed}"`,
  );
  writeFileSync(filePath, next, 'utf8');
}

function rewriteDocumentUrls(payload) {
  let next = payload;
  let replacements = 0;
  for (const [from, to] of urlMap.entries()) {
    const occurrences = next.split(from).length - 1;
    if (occurrences > 0) {
      next = next.replaceAll(from, to);
      replacements += occurrences;
    }
  }
  return { payload: next, replacements };
}

function patchCompressedAsset(filePath, globalName) {
  const inflated = inflateCompressedPayload(filePath, globalName);
  if (!inflated) {
    console.warn(`Skipped ${filePath}: no ${globalName} payload found.`);
    return false;
  }

  const rewritten = rewriteDocumentUrls(inflated.payload);
  if (rewritten.replacements === 0) {
    return false;
  }

  writeCompressedPayload(filePath, inflated.original, globalName, rewritten.payload);
  console.log(`Patched ${rewritten.replacements} URLs in ${filePath}`);
  return true;
}

function readGuideHeading(locale, pagePath) {
  const markdownPath = join(guideSourceRoot, locale, pagePath.replace(/\.html$/, '.md'));
  const markdown = readFileSync(markdownPath, 'utf8');
  const match = markdown.match(/^#\s+(.+)$/m);
  if (!match) {
    throw new Error(`Missing heading in ${markdownPath}`);
  }
  return match[1].replaceAll('`', '').trim();
}

function guideNavPath(locale, pagePath) {
  return `../guide/${locale}/${pagePath}`;
}

function indexGuideNodes(localeFolder) {
  const byPath = new Map();
  for (const child of localeFolder?.children ?? []) {
    if (child.path) {
      byPath.set(child.path, child);
    }
  }
  return byPath;
}

function buildLocaleGuideNavigation(nav, locale) {
  const localeFolder = nav.find((item) => item.text === locale);
  if (!localeFolder) {
    throw new Error(`TypeDoc navigation is missing the ${locale} Guide folder`);
  }

  const byPath = indexGuideNodes(localeFolder);
  const readmePath = guideNavPath(locale, 'README.html');
  const readmeNode = byPath.get(readmePath);
  if (!readmeNode) {
    throw new Error(`TypeDoc navigation is missing ${readmePath}`);
  }

  const sections = GUIDE_NAV_SECTIONS[locale].map((section) => ({
    text: section.title,
    children: section.pages.map((pagePath) => {
      const path = guideNavPath(locale, pagePath);
      const original = byPath.get(path);
      if (!original) {
        throw new Error(`TypeDoc navigation is missing ${path}`);
      }
      return {
        ...original,
        text: readGuideHeading(locale, pagePath),
        path,
      };
    }),
  }));

  const apiItems = nav.filter((item) => item.text !== 'en' && item.text !== 'ja');
  return [
    {
      ...readmeNode,
      text: readGuideHeading(locale, 'README.html'),
      path: readmePath,
      children: sections,
    },
    ...apiItems,
  ];
}

function patchGuideNavigation() {
  const navigationPath = join(apiAssetsRoot, 'navigation.js');
  const inflated = inflateCompressedPayload(navigationPath, 'navigationData');
  if (!inflated) {
    console.warn(`Skipped ${navigationPath}: no navigationData payload found.`);
    return;
  }

  const rewritten = rewriteDocumentUrls(inflated.payload);
  const nav = JSON.parse(rewritten.payload);
  const enNav = buildLocaleGuideNavigation(nav, 'en');
  const jaNav = buildLocaleGuideNavigation(nav, 'ja');

  writeCompressedPayload(
    navigationPath,
    inflated.original,
    'navigationData',
    JSON.stringify(enNav),
  );
  writeCompressedPayload(
    join(apiAssetsRoot, 'navigation-ja.js'),
    inflated.original,
    'navigationData',
    JSON.stringify(jaNav),
  );
  console.log(
    `Patched ${rewritten.replacements} URLs and localized Guide navigation in ${navigationPath}`,
  );
}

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

patchCompressedAsset(join(apiAssetsRoot, 'search.js'), 'searchData');
patchGuideNavigation();

let htmlUpdated = 0;
let seoUpdated = 0;
for (const htmlFile of collectHtmlFiles(apiRoot)) {
  const original = readFileSync(htmlFile, 'utf8');
  let next = original;

  for (const [from, to] of urlMap.entries()) {
    next = next.replaceAll(from, to);
  }

  const docsRelPath = relative(docsRoot, htmlFile).split('\\').join('/');
  const withSeo = injectSeoMetaTags(next, {
    title: extractHtmlTitle(next),
    canonicalPath: docsRelPath,
  });
  if (withSeo !== next) {
    seoUpdated += 1;
    next = withSeo;
  }

  if (next !== original) {
    writeFileSync(htmlFile, next, 'utf8');
    htmlUpdated += 1;
  }
}

console.log(`Updated document links in ${htmlUpdated} API HTML files.`);
console.log(`Injected canonical/OGP meta in ${seoUpdated} API HTML files.`);
