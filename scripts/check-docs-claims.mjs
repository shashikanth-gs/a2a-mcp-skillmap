#!/usr/bin/env node
/**
 * Documentation checks. Run with `npm run check:claims` (which builds first).
 *
 *   1. Wording. The README and the docs state what the bridge does and what CI proves. An open
 *      item belongs on one page, docs/compatibility.md, and in the short "Known limitations"
 *      list of the README, written as a fact about behaviour. This script fails when one of the
 *      phrases in DENY appears anywhere else. A sentence that needs such a phrase for another
 *      reason carries the marker `claims:allow` on the same line (in an HTML comment).
 *   2. Links. Every relative link and image in a Markdown file must point at a file that exists,
 *      and a `#fragment` must match a heading of the target page.
 *   3. Approvals markers. An `approvals:begin` comment must be closed by `approvals:end`.
 *   4. Generated content. The "At a glance" block of the README, docs/at-a-glance.json and
 *      docs/config-reference.md must match what their generators produce. The configuration
 *      reference is generated from the build (dist/); pass `--skip-generated` to leave step 4 out.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const DENY = [
  // "not tested", "not been tested", "not yet tested", "not yet verified", "not verified live"
  /\bnot\s+(?:(?:been|yet)\s+)*tested\b/i,
  /\bnot\s+(?:been\s+|yet\s+)+verified\b/i,
  /\bnot\s+verified\s+(?:live|yet|by\s+(?:us|this\s+project|the\s+project))\b/i,
  /\bnot\s+verified\s*(?:[.;,)|]|$)/i,
  /\b(?:has|have|was|were)\s+not\s+been\s+(?:run|exercised|observed|confirmed)\b/i,
  /\buntested\b/i,
  /\bunverified\b/i,
  /\bshould\s+(?:just\s+)?work\b/i,
  /\bso\s+far\s+only\b/i,
  /\bonly\s+(?:been\s+)?tested\s+(?:on|with|against)\b/i,
  /\bmay\s+not\s+work\b/i,
  /\bexperimental\b/i,
];
export const ALLOW_MARKER = 'claims:allow';

/** The one page where open items are listed. */
const WORDING_EXEMPT = new Set(['docs/compatibility.md', 'CHANGELOG.md']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage', 'tmp']);
/**
 * Pages that are linked before they are written. A link to one of them passes while the file is
 * missing. Remove an entry once its file exists.
 */
const PENDING_PAGES = new Set(['docs/releasing.md']);

function markdownUnder(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) markdownUnder(path, out);
    else if (name.endsWith('.md')) out.push(path);
  }
  return out;
}

const files = [
  ...['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md']
    .map((name) => join(ROOT, name))
    .filter(existsSync),
  ...markdownUnder(join(ROOT, 'docs')),
  ...markdownUnder(join(ROOT, 'examples')),
  ...markdownUnder(join(ROOT, 'tests')),
];
const name = (file) => relative(ROOT, file).replaceAll('\\', '/');
const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

// --- 1. Wording -------------------------------------------------------------------------------

const findings = [];
for (const file of files) {
  if (WORDING_EXEMPT.has(name(file))) continue;
  read(file)
    .split('\n')
    .forEach((line, index) => {
      if (line.includes(ALLOW_MARKER)) return;
      for (const pattern of DENY) {
        const match = line.match(pattern);
        if (match) findings.push(`${name(file)}:${index + 1}: wording "${match[0]}"`);
      }
    });
}

// --- 2. Links ---------------------------------------------------------------------------------

/** Lines of a Markdown file outside fenced code blocks, with inline code removed. */
function prose(text) {
  let fence;
  return text.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) {
      fence = marker[0];
      return '';
    }
    if (marker && fence === marker[0]) {
      fence = undefined;
      return '';
    }
    return fence ? '' : line.replace(/`[^`]*`/g, '');
  });
}

/** Heading anchors of a page, the way GitHub derives them. */
function anchors(file) {
  const seen = new Map();
  const out = new Set();
  let fence = false;
  for (const line of read(file).split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) fence = !fence;
    const heading = fence ? undefined : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (!heading) continue;
    const slug = heading
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    out.add(count === 0 ? slug : `${slug}-${count}`);
  }
  for (const id of read(file).matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(id[1]);
  return out;
}

const anchorCache = new Map();
const anchorsOf = (file) => {
  if (!anchorCache.has(file)) anchorCache.set(file, anchors(file));
  return anchorCache.get(file);
};

for (const file of files) {
  prose(read(file)).forEach((line, index) => {
    const targets = [
      ...[...line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map(
        (m) => m[1],
      ),
      ...[...line.matchAll(/\b(?:src|srcset|href)="([^"]+)"/g)].map((m) => m[1].split(/\s+/)[0]),
    ];
    for (const target of targets) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const [path, fragment] = target.split('#');
      const resolved = path ? resolve(dirname(file), decodeURIComponent(path)) : file;
      if (!existsSync(resolved)) {
        if (PENDING_PAGES.has(name(resolved))) continue;
        findings.push(`${name(file)}:${index + 1}: link to missing file ${target}`);
        continue;
      }
      if (fragment && resolved.endsWith('.md') && !anchorsOf(resolved).has(fragment)) {
        findings.push(`${name(file)}:${index + 1}: link to missing heading ${target}`);
      }
    }
  });
}

// --- 3. Approvals markers ---------------------------------------------------------------------

for (const file of files) {
  const text = read(file);
  const begins = text.match(/<!-- approvals:begin\b[^>]*-->/g)?.length ?? 0;
  const ends = text.match(/<!-- approvals:end -->/g)?.length ?? 0;
  if (begins !== ends) {
    findings.push(`${name(file)}: ${begins} approvals:begin but ${ends} approvals:end markers`);
  }
}

if (findings.length > 0) {
  console.error('Documentation checks failed.\n');
  for (const finding of findings) console.error(`  ${finding}`);
  console.error(
    '\nWording: state what is true, or move the open item to docs/compatibility.md ' +
      '(see CONTRIBUTING.md, "Writing documentation").',
  );
  process.exit(1);
}
console.log(
  `check:claims: ${files.length} Markdown files, wording and relative links are in order`,
);

// --- 4. Generated content ---------------------------------------------------------------------

if (!process.argv.includes('--skip-generated')) {
  for (const script of ['at-a-glance.mjs', 'config-reference.mjs']) {
    const result = spawnSync(process.execPath, [join(ROOT, 'scripts', script), '--check'], {
      stdio: 'inherit',
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}
