import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { git } from '@/core/git';

// Fixed dates: the same fixture gives the same SHAs in every run and every process.
process.env.GIT_AUTHOR_DATE = '2026-01-01T00:00:00Z';
process.env.GIT_COMMITTER_DATE = '2026-01-01T00:00:00Z';
process.env.GIT_CONFIG_GLOBAL = '/dev/null';

/** A fresh temp folder (real path, so it matches what git prints on macOS). */
export function tempDir(prefix = 'prbuddy-'): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    await Bun.write(join(dir, path), text);
  }
}

export async function commit(dir: string, message: string, files: Record<string, string>): Promise<void> {
  await writeFiles(dir, files);
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', message]);
}

/** A throwaway git repo with one commit on `main`. */
export async function makeRepo(): Promise<string> {
  const dir = tempDir('prbuddy-repo-');
  await git(dir, ['init', '-q', '-b', 'main']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
  await commit(dir, 'init', { 'README.md': '# test\n' });
  return dir;
}

const lines = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => `const ${tag}${i + 1} = ${i + 1};`).join('\n');

/**
 * main: src/a.ts (20 lines), REVIEW.md skipping tests. Branch feat/x (checked out):
 * edits a.ts line 10, adds src/b.ts, src/a.test.ts (skipped by REVIEW.md) and bun.lock (built-in skip).
 */
export async function makeFixture(): Promise<string> {
  const dir = await makeRepo();
  await commit(dir, 'base', {
    'src/a.ts': `${lines(20, 'a')}\n`,
    'REVIEW.md': '# Review\n\n## Skip\n\n- `**/*.test.ts`\n\n## Rules\n\n- Be kind.\n',
  });
  await git(dir, ['checkout', '-q', '-b', 'feat/x']);
  await commit(dir, 'add b\n\nCo-authored-by: Claude <noreply@anthropic.com>', {
    'src/a.ts': `${lines(20, 'a').replace('const a10 = 10;', 'const a10 = 100; // changed')}\n`,
    'src/b.ts': 'export function b() {\n  return 1;\n}\n',
    'src/a.test.ts': 'test("a", () => {});\n',
    'bun.lock': '{}\n',
  });
  return dir;
}

/** A draft that passes `prbuddy save` for makeFixture(). */
export const goodDraft = {
  '.prbuddy/reviews/branch-feat-x/draft/brief.md':
    '# Add b\n\n## Why\n\nWe need b.\n\n## What changed\n\n- adds b\n\n## Where to look\n\n- `src/b.ts:1`\n\n## Risk\n\nlow: tiny.\n',
  '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md':
    '# Add b\n\nIntro.\n\n## The new function\n\nAdds `b`, which returns 1.\n\n```show src/b.ts:1-3\nThe function.\n```\n\n### A tweak\n\nLine 10 changes too.\n\n```show src/a.ts:10-10\n```\n\n## Not covered\n\n- none\n',
  '.prbuddy/reviews/branch-feat-x/draft/suggestions.json': JSON.stringify([
    { path: 'src/b.ts', line: 2, kind: 'question', body: 'Why 1?', why: 'magic number', confidence: 'low' },
  ]),
};
