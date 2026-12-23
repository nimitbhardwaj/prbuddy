import type { DiffFile } from '@/core/diff';
import { git, showFile } from '@/core/git';

export type SkipReason = 'review-md' | 'generated';

export interface Rules {
  /** REVIEW.md from the base commit, as-is (guidance for the agent). Empty if there is none. */
  text: string;
  skip: { pattern: string; negate: boolean }[];
  defaults: boolean;
}

const BUILT_IN = [
  '**/package-lock.json',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
  '**/bun.lock',
  '**/bun.lockb',
  '**/Cargo.lock',
  '**/poetry.lock',
  '**/uv.lock',
  '**/Gemfile.lock',
  '**/go.sum',
  '**/composer.lock',
  '**/*.min.js',
  '**/*.min.css',
  '**/*.map',
  'vendor/**',
  'node_modules/**',
  'dist/**',
  'build/**',
].map((p) => new Bun.Glob(p));

const GENERATED_HEADER = /@generated|DO NOT EDIT/;

/** Reads the `## Skip` section: one backticked glob per bullet, `!glob` un-skips, `defaults: off`. */
export function parseRules(text: string): Rules {
  const rules: Rules = { text, skip: [], defaults: true };
  let inSkip = false;
  for (const line of text.split('\n')) {
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      inSkip = heading[1] === '##' && heading[2]?.toLowerCase() === 'skip';
      continue;
    }
    if (!inSkip) continue;
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)?.[1]?.trim();
    if (!bullet) continue;
    if (/^`?defaults:\s*off`?$/i.test(bullet)) {
      rules.defaults = false;
      continue;
    }
    const glob = /^`([^`]+)`/.exec(bullet)?.[1]?.trim();
    if (!glob) continue;
    const negate = glob.startsWith('!');
    rules.skip.push({ pattern: negate ? glob.slice(1) : glob, negate });
  }
  return rules;
}

/** REVIEW.md is read from the base commit, so a change can't rewrite the rules it's reviewed by. */
export async function loadRules(root: string, baseSha: string): Promise<Rules> {
  return parseRules((await showFile(root, baseSha, 'REVIEW.md')) ?? '');
}

async function attributeSkips(root: string, baseSha: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const out = await git(
    root,
    ['check-attr', '--source', baseSha, '-z', '--stdin', 'linguist-generated', 'linguist-vendored'],
    paths.map((p) => `${p}\0`).join(''),
  );
  const parts = out.split('\0');
  const skipped = new Set<string>();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, , value] = [parts[i], parts[i + 1], parts[i + 2]];
    if (path && (value === 'set' || value === 'true')) skipped.add(path);
  }
  return skipped;
}

async function hasGeneratedHeader(root: string, sha: string, path: string): Promise<boolean> {
  const text = await showFile(root, sha, path);
  return text !== null && GENERATED_HEADER.test(text.split('\n', 5).join('\n'));
}

/** Which changed files are skipped, and why. REVIEW.md itself is never skipped. */
export async function computeSkips(
  root: string,
  rules: Rules,
  baseSha: string,
  headSha: string,
  files: DiffFile[],
): Promise<Map<string, SkipReason>> {
  const skips = new Map<string, SkipReason>();
  const candidates = files.filter((f) => f.path !== 'REVIEW.md');
  if (rules.defaults) {
    const byAttr = await attributeSkips(
      root,
      baseSha,
      candidates.map((f) => f.path),
    );
    for (const f of candidates) {
      if (byAttr.has(f.path) || BUILT_IN.some((g) => g.match(f.path))) skips.set(f.path, 'generated');
    }
    const rest = candidates.filter((f) => !skips.has(f.path) && !f.binary);
    // ponytail: one `git show` per file, in batches; switch to `git cat-file --batch` if this gets slow.
    for (let i = 0; i < rest.length; i += 16) {
      const batch = rest.slice(i, i + 16);
      // An existing file is generated only if it was at the base: adding `@generated` can't hide an edit.
      // A new file has only its own header to go by.
      const flags = await Promise.all(
        batch.map((f) =>
          f.status === 'added'
            ? hasGeneratedHeader(root, headSha, f.path)
            : hasGeneratedHeader(root, baseSha, f.oldPath ?? f.path),
        ),
      );
      batch.forEach((f, j) => {
        if (flags[j]) skips.set(f.path, 'generated');
      });
    }
  }
  for (const f of candidates) {
    for (const rule of rules.skip) {
      if (!new Bun.Glob(rule.pattern).match(f.path)) continue;
      if (rule.negate) skips.delete(f.path);
      else skips.set(f.path, 'review-md');
    }
  }
  return skips;
}
