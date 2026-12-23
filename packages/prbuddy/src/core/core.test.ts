import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { answer, decideAcp } from '@/agent/acp';
import { allowCommand, decide, withAgentEnv } from '@/agent/adapter';
import { checkConsent } from '@/agent/ask';
import { claudeExecutable } from '@/agent/claude';
import { allowedTools, claudeCliAgent } from '@/agent/claude-cli';
import { flagFor } from '@/agent/generate';
import { commentAdd, commentEdit, commentReply } from '@/commands/comment';
import { runCommand } from '@/commands/define';
import { diff } from '@/commands/diff';
import { ghPush } from '@/commands/github';
import { progress, review } from '@/commands/review';
import { save } from '@/commands/save';
import { grep, show } from '@/commands/show';
import { loadConfig } from '@/core/config';
import { type DiffFile, parseDiff, remapLine } from '@/core/diff';
import { git } from '@/core/git';
import { buildReview, mergeGithubComments, suggestionBlock } from '@/core/github';
import { parseRules } from '@/core/rules';
import { reviewId, slug } from '@/core/target';
import { checkCommentRange, parseWalkthrough, validateSuggestions, validateWalkthrough } from '@/core/walkthrough';
import { commit, goodDraft, makeFixture, makeRepo, tempDir, writeFiles } from '@/testing';

const B = { branch: 'feat/x', base: 'main' };

describe('diff parser', () => {
  const patch = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -1,3 +1,3 @@ fn
 one
-two
+TWO
 three
diff --git a/old.ts b/new.ts
similarity index 90%
rename from old.ts
rename to new.ts
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1 +0,0 @@
--- not a header
`;
  const files = parseDiff(patch);
  test('line numbers on both sides', () => {
    const a = files[0];
    expect(a?.hunks[0]?.lines).toEqual([
      { type: 'ctx', old: 1, new: 1, text: 'one' },
      { type: 'del', old: 2, text: 'two' },
      { type: 'add', new: 2, text: 'TWO' },
      { type: 'ctx', old: 3, new: 3, text: 'three' },
    ]);
  });
  test('renames and deletions; a removed line starting with "--" stays a line', () => {
    expect(files[1]).toMatchObject({ path: 'new.ts', oldPath: 'old.ts', status: 'renamed' });
    expect(files[2]).toMatchObject({ path: 'gone.ts', status: 'deleted', deletions: 1 });
    expect(files[2]?.hunks[0]?.lines[0]?.text).toBe('-- not a header');
  });
});

describe('REVIEW.md rules', () => {
  test('skip globs, negation, defaults off', () => {
    const r = parseRules(
      '# R\n\n## Skip\n\n- `docs/**`\n- `!docs/keep.md`\n- defaults: off\n\n## Rules\n\n- `not/a/skip`\n',
    );
    expect(r.skip).toEqual([
      { pattern: 'docs/**', negate: false },
      { pattern: 'docs/keep.md', negate: true },
    ]);
    expect(r.defaults).toBe(false);
  });

  test('skips: REVIEW.md globs, lockfiles, @generated; read from the base, not the head', async () => {
    const repo = await makeFixture();
    // The branch tries to un-skip tests and adds a generated file; neither may change the base's rules.
    // Nor may a header added to an existing file skip it.
    const a = await git(repo, ['show', 'HEAD:src/a.ts']);
    await commit(repo, 'sneaky', {
      'REVIEW.md': '# none\n',
      'src/gen.ts': '// @generated\nexport {};\n',
      'src/a.ts': `// @generated\n${a}`,
    });
    const r = await runCommand(diff, B, { cwd: repo, home: tempDir() });
    expect(Object.fromEntries(r.skipped.map((s) => [s.path, s.reason]))).toEqual({
      'bun.lock': 'generated',
      'src/a.test.ts': 'review-md',
      'src/gen.ts': 'generated',
    });
    expect(r.rulesEdited).toBe(true);
    expect(r.aiAssisted).toEqual({ commits: 1, total: 2 });
  });

  test('linguist-generated in .gitattributes', async () => {
    const repo = await makeFixture();
    await git(repo, ['checkout', '-q', 'main']);
    await commit(repo, 'attrs', { '.gitattributes': 'src/b.ts linguist-generated\n' });
    await git(repo, ['checkout', '-q', 'feat/x']);
    const r = await runCommand(diff, B, { cwd: repo, home: tempDir() });
    expect(r.skipped.map((s) => s.path)).toContain('src/b.ts');
  });
});

describe('big changes', () => {
  test('hard stop unless --force; area mode above the thresholds', async () => {
    const repo = await makeFixture();
    await writeFiles(repo, {
      '.prbuddy/config.json': JSON.stringify({ bigChange: { files: 1, lines: 2, hardStopLines: 4 } }),
    });
    const ctx = { cwd: repo, home: tempDir() };
    await expect(runCommand(diff, B, ctx)).rejects.toThrow('too big');
    const r = await runCommand(diff, { ...B, force: true }, ctx);
    expect(r.size.mode).toBe('area');
    expect(r.size.areas?.[0]?.area).toBe('src/**');
  });

  test('a folder that is still too big splits one level deeper', async () => {
    const repo = await makeRepo();
    await git(repo, ['checkout', '-q', '-b', 'mono']);
    await commit(repo, 'mono', {
      'packages/web/a.ts': 'a\n',
      'packages/web/b.ts': 'b\n',
      'packages/cli/c.ts': 'c\n',
      'packages/README.md': 'r\n',
    });
    await writeFiles(repo, {
      '.prbuddy/config.json': JSON.stringify({ bigChange: { files: 1, lines: 100, hardStopLines: 1000 } }),
    });
    const r = await runCommand(diff, { branch: 'mono', base: 'main' }, { cwd: repo, home: tempDir() });
    expect(r.size.areas?.map((a) => a.area).sort()).toEqual(['packages/*', 'packages/cli/**', 'packages/web/**']);
  });
});

describe('comment ranges', () => {
  const [f] = parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,3 @@\n a\n+b\n+c\n');
  test('a range inside the diff passes', () => expect(checkCommentRange(f, 'x', 'new', 1, 3)).toBeNull());
  test('a backwards range is rejected, even when its lines are in the diff', () => {
    expect(checkCommentRange(f, 'x', 'new', 3, 1)).toContain('before line');
    expect(checkCommentRange(f, 'x', 'new', 500, 1)).toContain('before line');
  });
  test('a suggested fix replaces new-side lines only', () => {
    const index = { files: new Map([['x', f as DiffFile]]), headPaths: new Set<string>() };
    const one = (side: string) =>
      JSON.stringify([{ path: 'x', line: 2, side, kind: 'bug', body: 'b', why: 'w', confidence: 'high', fix: 'B' }]);
    expect(validateSuggestions(one('new'), index).problems).toEqual([]);
    expect(validateSuggestions(one('old'), index).problems[0]?.message).toContain('new-side');
  });
});

describe('walkthrough depth', () => {
  /** A new file of `n` added lines. */
  const added = (path: string, n: number) =>
    parseDiff(
      `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${n} @@\n${'+x\n'.repeat(n)}`,
    )[0] as DiffFile;
  const indexOf = (...files: DiffFile[]) => ({
    files: new Map(files.map((f) => [f.path, f])),
    headPaths: new Set<string>(),
  });
  const doc = (shows: string[], notCovered: string) =>
    `# T\n\n## Code\n\nWhy.\n\n${shows.map((s) => `\`\`\`show ${s}\n\`\`\`\n\nMore.\n\n`).join('')}## Not covered\n\n- ${notCovered}\n`;
  const messages = (md: string, index: ReturnType<typeof indexOf>) =>
    validateWalkthrough(md, index).problems.map((p) => p.message);

  test('a code file with a real change cannot hide under Not covered; tests, docs and tiny changes can', () => {
    const index = indexOf(
      added('src/a.ts', 20),
      added('src/ui.tsx', 40),
      added('src/a.test.ts', 300),
      added('README.md', 80),
      added('src/tiny.ts', 5),
    );
    const out = messages(
      doc(['src/a.ts:1-20'], 'Rest: `src/ui.tsx`, `src/a.test.ts`, `README.md`, `src/tiny.ts`'),
      index,
    );
    expect(out.filter((m) => m.includes('changed lines of code'))).toEqual([
      expect.stringContaining('src/ui.tsx has 40'),
    ]);
  });

  test('a big change needs a stop per ~200 lines of code; tests do not count', () => {
    const index = indexOf(added('src/a.ts', 450), added('src/a.test.ts', 2000));
    const few = messages(doc(['src/a.ts:1-50', 'src/a.ts:100-150'], 'Tests: `src/a.test.ts`'), index);
    expect(few).toContainEqual(expect.stringContaining('450 changed lines of code need at least 3 stops'));
    const enough = messages(
      doc(['src/a.ts:1-50', 'src/a.ts:100-150', 'src/a.ts:300-340'], 'Tests: `src/a.test.ts`'),
      index,
    );
    expect(enough.filter((m) => m.includes('need at least'))).toEqual([]);
  });
});

describe('following lines across commits', () => {
  // Old → new: two lines inserted at the top, old line 11 changed, old line 15 removed.
  const [f] = parseDiff(
    'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -0,0 +1,2 @@\n+x\n+y\n@@ -11 +13 @@\n-old\n+new\n@@ -15 +16,0 @@\n-gone\n',
  );
  test('lines move with insertions and removals above them; changed lines have no new place', () => {
    if (!f) throw new Error('no file');
    expect([1, 10, 11, 12, 15, 16].map((n) => remapLine(f, n))).toEqual([3, 12, null, 14, null, 17]);
  });
});

describe('save validation', () => {
  async function saveWith(files: Record<string, string>) {
    const repo = await makeFixture();
    await writeFiles(repo, { ...goodDraft, ...files });
    return runCommand(save, B, { cwd: repo, home: tempDir() });
  }

  test('a good draft saves', async () => {
    expect((await saveWith({})).stops).toBe(2);
  });

  test('uncovered files, bad refs, skipped files and off-diff suggestions are errors', async () => {
    const err = await saveWith({
      '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md':
        '# T\n\n## A\n\n```show src/a.ts:1-2\n```\n\n```show src/a.test.ts:1-1\n```\n\nSee `nope.ts:3`.\n\n##### Too deep\n',
      '.prbuddy/reviews/branch-feat-x/draft/suggestions.json': JSON.stringify([
        { path: 'src/a.ts', line: 1, kind: 'nit', body: 'x', why: 'y', confidence: 'low' },
      ]),
    }).catch((e: Error) => e.message);
    expect(err).toContain("walkthrough.md:5: src/a.ts:1-2 doesn't overlap a changed hunk");
    expect(err).toContain('src/a.test.ts is skipped');
    expect(err).toContain("`nope.ts` doesn't exist");
    expect(err).toContain('headings deeper than ####');
    expect(err).toContain('src/b.ts is changed but not shown, linked');
    expect(err).toContain('suggestion 1: src/a.ts:1 (new) is not in the diff');
  });

  test('walkthrough is a story with code as evidence: text before each stop, code in each chapter', async () => {
    const err = await saveWith({
      '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md':
        '# T\n\n## Overview\n\nHow it fits.\n\n## Big\n\n```show src/a.ts:1-70\n```\n\nWhy.\n\n```show src/b.ts:1-1\n```\n\n```show src/b.ts:2-2\n```\n\n## Only text\n\n### Still text\n\nNo code.\n\n## Not covered\n\n- none\n\n## Questions for the author\n\n- why?\n',
    }).catch((e: Error) => e.message);
    expect(err).toContain('src/a.ts:1-70 is 70 lines');
    expect(err).toContain('explain src/a.ts:1-70 before showing it'); // right after a heading
    expect(err).not.toContain('explain src/b.ts:1-1'); // "Why." introduces it
    expect(err).toContain('explain src/b.ts:2-2 before showing it'); // right after another stop
    expect(err).toContain('"Only text" shows no code');
    for (const free of ['Overview', 'Not covered', 'Questions for the author']) {
      expect(err).not.toContain(`"${free}" shows no code`);
    }
  });

  test('sections may be text only; refs to changed code are fine and count as coverage', async () => {
    const md =
      '# T\n\n## B\n\nAdds `b`.\n\n```show src/b.ts:1-3\n```\n\n### Why line 10\n\nSee `src/a.ts:10`, which changes too.\n\n## Not covered\n\n- Nothing else: `src/b.ts`, `src/a.ts`\n';
    expect((await saveWith({ '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md': md })).stops).toBe(1);
    const linkedOnly = '# T\n\n## B\n\nAdds `b`; `src/a.ts:10` changes too.\n\n```show src/b.ts:1-3\n```\n';
    expect((await saveWith({ '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md': linkedOnly })).stops).toBe(1);
  });

  test('brief needs its sections and a risk level', async () => {
    const err = await saveWith({
      '.prbuddy/reviews/branch-feat-x/draft/brief.md': '# T\n\n## Why\n\nx\n\n## Risk\n\nsmall\n',
    }).catch((e: Error) => e.message);
    expect(err).toContain('missing section `## What changed`');
    expect(err).toContain('Risk must start with low, medium or high');
  });

  test('regenerating keeps comments and read marks, replaces suggestion drafts', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const { comments } = await runCommand(review, { review: 'branch-feat-x' }, ctx);
    const { commentAdd } = await import('@/commands/comment');
    const { progress } = await import('@/commands/review');
    await runCommand(commentAdd, { review: 'branch-feat-x', body: 'mine', path: 'src/a.ts', line: 10 }, ctx);
    await runCommand(progress, { review: 'branch-feat-x', read: 'src/b.ts:1-3' }, ctx);
    // New commit moves line 10 out of the diff: the comment becomes outdated.
    await commit(repo, 'revert a', { 'src/a.ts': await git(repo, ['show', 'main:src/a.ts']) });
    await writeFiles(repo, {
      ...goodDraft,
      '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md':
        '# Add b\n\n## The new function\n\nAdds `b`.\n\n```show src/b.ts:1-3\n```\n\n## Not covered\n\n- none\n',
    });
    await runCommand(save, B, ctx);
    const after = await runCommand(review, { review: 'branch-feat-x' }, ctx);
    expect(after.comments.find((c) => c.body === 'mine')?.outdated).toBe(true);
    expect(after.comments.filter((c) => c.source === 'suggestion')).toHaveLength(1);
    expect(after.comments.find((c) => c.source === 'suggestion')?.id).not.toBe(comments[0]?.id);
    expect(after.progress.readStops).toEqual(['src/b.ts:1-3']);
    expect(after.meta.title).toBe('Add b');
  });

  test('save stores the commit `diff` showed; show reads it; Ask pins the saved head', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const first = (await runCommand(review, { review: 'branch-feat-x' }, ctx)).meta.headSha;
    await commit(repo, 'two', { 'src/b.ts': 'export function b() {\n  return 2;\n}\n' });
    const d = await runCommand(diff, B, ctx); // regenerating: the agent starts here
    const line2 = async () => (await runCommand(show, { ...B, path: 'src/b.ts:2-2' }, ctx)).text;
    expect(await line2()).toBe('  return 2;');
    process.env.PRBUDDY_HEAD = first; // what Ask sets
    expect(await line2()).toBe('  return 1;');
    expect((await runCommand(diff, B, ctx)).target.headSha).toBe(first); // and it leaves the pin below alone
    delete process.env.PRBUDDY_HEAD;
    // The branch moves on while the agent writes: save still stores what it read, and says so.
    await commit(repo, 'three', { 'src/b.ts': 'export function b() {\n  return 3;\n}\n' });
    await writeFiles(repo, goodDraft);
    const saved = await runCommand(save, B, ctx);
    expect(saved.warnings.join('\n')).toContain('regenerate for the new commits');
    expect((await runCommand(review, { review: 'branch-feat-x' }, ctx)).meta.headSha).toBe(d.target.headSha);
  });

  test('after new commits, comments follow their lines and touched files need review again', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    const id = { review: 'branch-feat-x' };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const head = (await runCommand(review, id, ctx)).meta.headSha;
    await runCommand(commentAdd, { ...id, body: 'on a10', path: 'src/a.ts', line: 10 }, ctx);
    await runCommand(commentAdd, { ...id, body: 'on a11', path: 'src/a.ts', line: 11 }, ctx);
    await runCommand(progress, { ...id, reviewed: 'src/a.ts' }, ctx);
    await runCommand(progress, { ...id, reviewed: 'src/b.ts' }, ctx);
    await runCommand(progress, { ...id, read: 'src/b.ts:1-3' }, ctx);
    await runCommand(progress, { ...id, read: 'src/a.ts:10-10' }, ctx);
    // Two lines on top of a.ts, and line 11 changes; b.ts is untouched.
    const a = (await git(repo, ['show', 'HEAD:src/a.ts'])).replace('const a11 = 11;', 'const a11 = 110;');
    await commit(repo, 'more', { 'src/a.ts': `// one\n// two\n${a}` });
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const after = await runCommand(review, id, ctx);
    expect(after.comments.find((c) => c.body === 'on a10')).toMatchObject({ line: 12, outdated: false });
    expect(after.comments.find((c) => c.body === 'on a11')).toMatchObject({ line: 11, outdated: true });
    expect(after.progress).toEqual({ readStops: ['src/b.ts:1-3'], reviewedFiles: ['src/b.ts'] });
    expect(after.meta.since).toEqual({ headSha: head, files: ['src/a.ts'] });
  });

  test('old-side comments follow the merge base when the branch is rebased', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    const id = { review: 'branch-feat-x' };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    for (const line of [10, 11])
      await runCommand(commentAdd, { ...id, body: `old ${line}`, path: 'src/a.ts', line, side: 'old' }, ctx);
    await git(repo, ['checkout', '-q', 'main']);
    const a = (await git(repo, ['show', 'main:src/a.ts'])).replace('const a11 = 11;', 'const a11 = 110;');
    await commit(repo, 'base moves', { 'src/a.ts': `// one\n// two\n${a}` });
    await git(repo, ['checkout', '-q', 'feat/x']);
    const mine = a.replace('const a10 = 10;', 'const a10 = 100; // changed');
    await git(repo, ['merge', '-q', '--no-commit', '-X', 'ours', 'main']).catch(() => {});
    await commit(repo, 'merge main', { 'src/a.ts': `// one\n// two\n${mine}` });
    await writeFiles(repo, {
      ...goodDraft,
      '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md': goodDraft[
        '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md'
      ].replace('src/a.ts:10-10', 'src/a.ts:12-12'),
    });
    await runCommand(save, B, ctx);
    const { comments } = await runCommand(review, id, ctx);
    expect(comments.find((c) => c.body === 'old 10')).toMatchObject({ line: 12, outdated: false });
    expect(comments.find((c) => c.body === 'old 11')).toMatchObject({ outdated: true });
  });

  test('a range whose last line left the diff is outdated', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    const id = { review: 'branch-feat-x' };
    const a = await git(repo, ['show', 'main:src/a.ts']);
    const edit = (...ns: number[]) => ns.reduce((s, n) => s.replace(`a${n} = ${n};`, `a${n} = 0;`), a);
    const draft = {
      ...goodDraft,
      '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md': goodDraft[
        '.prbuddy/reviews/branch-feat-x/draft/walkthrough.md'
      ].replace('src/a.ts:10-10', 'src/a.ts:5-5'),
    };
    await commit(repo, 'two edits', { 'src/a.ts': edit(5, 11) });
    await writeFiles(repo, draft);
    await runCommand(save, B, ctx);
    await runCommand(commentAdd, { ...id, body: 'range', path: 'src/a.ts', line: 7, endLine: 9 }, ctx);
    await commit(repo, 'one edit', { 'src/a.ts': edit(5) }); // the diff now ends at line 8
    await writeFiles(repo, draft);
    await runCommand(save, B, ctx);
    const { comments } = await runCommand(review, id, ctx);
    expect(comments.find((c) => c.body === 'range')?.outdated).toBe(true);
  });

  test('replying to a draft suggestion keeps it (and your reply) when you regenerate', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const [draft] = (await runCommand(review, B, ctx)).comments;
    const reply = await runCommand(commentReply, { ...B, id: draft?.id, body: 'a long answer' }, ctx);
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const ids = (await runCommand(review, B, ctx)).comments.map((c) => c.id);
    expect(ids).toContain(reply.id);
    expect(ids).toContain(reply.replyTo ?? '');
  });

  test('the working tree is never touched', async () => {
    const repo = await makeFixture();
    await Bun.write(join(repo, 'src/a.ts'), 'local edit\n');
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, { cwd: repo, home: tempDir() });
    expect(await Bun.file(join(repo, 'src/a.ts')).text()).toBe('local edit\n');
    expect((await git(repo, ['status', '--porcelain'])).trim()).toBe('M src/a.ts');
  });
});

describe('walkthrough outline', () => {
  test('unique anchor ids and stops under their heading', () => {
    const { walkthrough } = parseWalkthrough('# T\n\n## Auth\n\n### Auth\n\n```show a.ts:1-2\ncap\n```\n\n## Auth\n');
    expect(walkthrough.outline.map((h) => h.id)).toEqual(['auth', 'auth-2', 'auth-3']);
    expect(walkthrough.stops[0]).toMatchObject({ id: 'a.ts:1-2', caption: 'cap', heading: 'auth-2' });
  });
});

describe('claude executable', () => {
  test('PRBUDDY_CLAUDE wins, then claude on PATH, else the SDK picks its own', async () => {
    const dir = tempDir();
    await writeFiles(dir, { claude: '#!/bin/sh\n' });
    await Bun.$`chmod +x ${join(dir, 'claude')}`;
    expect(claudeExecutable({ PRBUDDY_CLAUDE: '/x/claude', PATH: dir })).toBe('/x/claude');
    expect(claudeExecutable({ PATH: dir })).toBe(join(dir, 'claude'));
    expect(claudeExecutable({ PATH: tempDir() })).toBeUndefined();
  });
});

describe('agent permission policy', () => {
  const root = '/repo';
  test('reads stay inside the repo', () => {
    expect(decide('ask', root, 'Read', { file_path: '/repo/src/a.ts' }).allow).toBe(true);
    expect(decide('ask', root, 'Read', { file_path: 'src/a.ts' }).allow).toBe(true);
    expect(decide('ask', root, 'Grep', { pattern: 'x' }).allow).toBe(true);
    expect(decide('ask', root, 'Read', { file_path: '/etc/passwd' }).allow).toBe(false);
    expect(decide('ask', root, 'Read', { file_path: '/repo/../etc/passwd' }).allow).toBe(false);
    expect(decide('ask', root, 'Read', { file_path: '/repository/x' }).allow).toBe(false);
    expect(decide('ask', root, 'Glob', { pattern: '*', path: '~/.ssh' }).allow).toBe(false);
    expect(decide('ask', root, 'Glob', { pattern: 'src/**/*.ts' }).allow).toBe(true);
    expect(decide('ask', root, 'Glob', { pattern: '/etc/**' }).allow).toBe(false);
    expect(decide('ask', root, 'Glob', { pattern: '../**' }).allow).toBe(false);
  });
  test('a link in the repo is judged by where it leads', async () => {
    const repo = await makeRepo();
    const outside = tempDir();
    await writeFiles(outside, { id_rsa: 'secret' });
    await writeFiles(repo, { 'src/a.ts': 'a', '.prbuddy/reviews/pr-1/draft/brief.md': 'x' });
    symlinkSync(outside, join(repo, 'docs'));
    symlinkSync(join(repo, 'src'), join(repo, 'lib'));
    expect(decide('ask', repo, 'Read', { file_path: 'docs/id_rsa' }).allow).toBe(false);
    expect(decide('ask', repo, 'Glob', { pattern: 'docs/**' }).allow).toBe(false);
    expect(decide('ask', repo, 'Read', { file_path: 'lib/a.ts' }).allow).toBe(true);
    const write = (p: string) => decide('generate', repo, 'Write', { file_path: `.prbuddy/reviews/${p}` }).allow;
    expect(write('pr-1/draft/brief.md')).toBe(true);
    symlinkSync(join(outside, 'not-there-yet'), join(repo, '.prbuddy/reviews/pr-1/draft/walkthrough.md'));
    expect(write('pr-1/draft/walkthrough.md')).toBe(false);
    symlinkSync(outside, join(repo, '.prbuddy/reviews/pr-2'));
    expect(write('pr-2/draft/brief.md')).toBe(false);
  });
  test('the prbuddy shim is outside the repo, and gone after the run', async () => {
    const bin = await withAgentEnv(undefined, async (env) => {
      const dir = env.PATH?.split(':')[0] ?? '';
      expect(existsSync(join(dir, 'prbuddy'))).toBe(true);
      return dir;
    });
    expect(bin).toContain('prbuddy-bin-');
    expect(existsSync(bin)).toBe(false);
  });
  test("a branch can't agree to send code for you", async () => {
    const repo = await makeRepo();
    const home = tempDir();
    await writeFiles(repo, { '.prbuddy/consent': 'agreed' });
    await expect(checkConsent(home, repo, false)).rejects.toThrow('Agree once');
    await checkConsent(home, repo, true);
    await checkConsent(home, repo, false);
    await expect(checkConsent(home, await makeRepo(), false)).rejects.toThrow('Agree once');
  });
  test('generate --review targets that review, not the current branch', () => {
    expect(flagFor({ review: 'pr-482' })).toBe('--pr 482');
    expect(() => flagFor({ review: 'branch-feat-x' })).toThrow('pass --branch');
  });
  test("a repo's own config can't choose the agent command", async () => {
    const repo = await makeRepo();
    const home = tempDir();
    await writeFiles(repo, { '.prbuddy/config.json': JSON.stringify({ agent: 'acp', acp: { command: 'evil' } }) });
    expect((await loadConfig(repo, home)).acp).toBeUndefined();
    await writeFiles(home, { '.config/prbuddy/config.json': JSON.stringify({ acp: { command: 'gemini' } }) });
    expect((await loadConfig(repo, home)).acp?.command).toBe('gemini');
  });
  test('a quoted regex may use shell characters; nothing outside the quotes may', () => {
    for (const re of ['foo|bar', 'fn\\(', 'end$', '(a|b){2}', 'say "hi"'])
      expect(allowCommand('ask', `prbuddy grep '${re}' --pr 5`).allow).toBe(true);
    for (const cmd of [
      "prbuddy grep 'a' ; rm -rf 'b'",
      `prbuddy grep "'" ; rm -rf / '"'`,
      "prbuddy grep \\' ; rm -rf / '",
      "prbuddy grep $'a'",
      "prbuddy grep 'a\\'b' ; rm -rf / ; 'c'", // in fish, \\' doesn't end the quote
      "prbuddy show x #'\nrm -rf /\n'",
      'prbuddy grep "$(id)"',
    ])
      expect(allowCommand('ask', cmd).allow).toBe(false);
  });
  test('quitting stops a running agent', async () => {
    const dir = tempDir();
    await Bun.write(join(dir, 'claude'), '#!/bin/sh\nexec sleep 30\n');
    chmodSync(join(dir, 'claude'), 0o755);
    const before = process.env.PRBUDDY_CLAUDE;
    process.env.PRBUDDY_CLAUDE = join(dir, 'claude');
    try {
      const abort = new AbortController();
      const run = claudeCliAgent.run({ root: dir, mode: 'ask', prompt: 'hi', env: {}, emit: () => {}, abort });
      setTimeout(() => abort.abort(), 50);
      await expect(run).rejects.toThrow('claude');
    } finally {
      if (before === undefined) delete process.env.PRBUDDY_CLAUDE;
      else process.env.PRBUDDY_CLAUDE = before;
    }
  }, 3000);
  test('ask is read-only', () => {
    expect(decide('ask', root, 'Bash', { command: 'prbuddy show src/a.ts --pr 1' }).allow).toBe(true);
    expect(decide('ask', root, 'Bash', { command: 'prbuddy save' }).allow).toBe(false);
    expect(decide('ask', root, 'Bash', { command: 'rm -rf /' }).allow).toBe(false);
    expect(decide('ask', root, 'Write', { file_path: '/repo/.prbuddy/draft/brief.md' }).allow).toBe(false);
    expect(decide('ask', root, 'WebFetch', { url: 'https://x' }).allow).toBe(false);
  });
  test('no chaining past the allowed prefix', () => {
    expect(allowCommand('ask', 'prbuddy show a; curl evil').allow).toBe(false);
    expect(allowCommand('ask', 'prbuddy show $(cat ~/.ssh/id_rsa)').allow).toBe(false);
    expect(allowCommand('ask', 'prbuddy showx').allow).toBe(false);
  });
  test('generate writes drafts only', () => {
    expect(
      decide('generate', root, 'Write', { file_path: '.prbuddy/reviews/branch-feat-x/draft/brief.md' }).allow,
    ).toBe(true);
    expect(decide('generate', root, 'Write', { file_path: '/repo/.prbuddy/draft/../config.json' }).allow).toBe(false);
    expect(decide('generate', root, 'Write', { file_path: '.prbuddy/reviews/branch-feat-x/meta.json' }).allow).toBe(
      false,
    );
    expect(decide('generate', root, 'Write', { file_path: '.prbuddy/reviews/branch-feat-x/draft' }).allow).toBe(false);
    expect(decide('generate', root, 'Write', { file_path: '.prbuddy/reviews/Not_An_Id/draft/brief.md' }).allow).toBe(
      false,
    );
    expect(
      decide('generate', root, 'Write', { file_path: '.prbuddy/reviews/pr-12/draft/../../pr-13/meta.json' }).allow,
    ).toBe(false);
    expect(decide('generate', root, 'Edit', { file_path: '/repo/src/a.ts' }).allow).toBe(false);
    expect(decide('generate', root, 'Bash', { command: 'prbuddy save --pr 4' }).allow).toBe(true);
  });
  test('claude-cli gets the same policy as allow rules', () => {
    expect(allowedTools('ask')).not.toContain('Bash(prbuddy save:*)');
    expect(allowedTools('generate')).toContain('Write(./.prbuddy/reviews/*/draft/**)');
    // Reads stay in the repo here too: no bare Read, Glob or Grep.
    for (const mode of ['ask', 'generate'] as const) {
      expect(allowedTools(mode)).toContain('Read(./**)');
      expect(allowedTools(mode).filter((t) => ['Read', 'Glob', 'Grep'].includes(t))).toEqual([]);
    }
  });
  test('ACP: allow only once, never always; reads must say where', () => {
    const run = { mode: 'ask' as const, root: '/repo' };
    const req = (kind: string, locations?: { path: string }[]) =>
      ({
        sessionId: 's',
        toolCall: { toolCallId: 't', kind, ...(locations ? { locations } : {}) },
        options: [
          { optionId: 'always', kind: 'allow_always', name: 'Always' },
          { optionId: 'once', kind: 'allow_once', name: 'Once' },
          { optionId: 'no', kind: 'reject_once', name: 'No' },
        ],
      }) as unknown as Parameters<typeof decideAcp>[1];
    expect(answer(req('read'), { allow: true })).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
    const onlyAlways = { ...req('read'), options: [{ optionId: 'always', kind: 'allow_always', name: 'A' }] };
    expect(answer(onlyAlways as never, { allow: true }).outcome.outcome).toBe('cancelled');
    expect(decideAcp(run, req('read', [{ path: '/repo/src/a.ts' }])).allow).toBe(true);
    expect(decideAcp(run, req('read', [{ path: '/etc/passwd' }])).allow).toBe(false);
    expect(decideAcp(run, req('search')).allow).toBe(false);
  });
});

describe('git', () => {
  test("someone's git config doesn't change the diff or the search", async () => {
    const repo = await makeRepo();
    await commit(repo, 'base', { 'a/x.ts': '1\n2\n3\n', 'up.txt': 'one\n', '.gitattributes': '*.txt diff=up\n' });
    await git(repo, ['checkout', '-q', '-b', 'feat/x']);
    await commit(repo, 'change', { 'a/x.ts': '1\ntwo\n3\n', 'up.txt': 'two\n', 'b/blob': '\0\0' });
    const ctx = { cwd: repo, home: tempDir() };
    const read = async () => [
      (await runCommand(diff, B, ctx)).files,
      (await runCommand(grep, { ...B, pattern: 'two' }, ctx)).matches,
    ];
    const plain = await read();
    expect((plain[0] as { path: string }[]).map((f) => f.path)).toEqual(['a/x.ts', 'b/blob', 'up.txt']);
    const config = { 'diff.noprefix': 'true', 'diff.up.textconv': 'tr a-z A-Z <', 'diff.context': '0' };
    for (const [k, v] of Object.entries({ ...config, 'grep.column': 'true', 'color.ui': 'always' }))
      await git(repo, ['config', k, v]);
    expect(await read()).toEqual(plain);
  });

  test('a PR is fetched from the repo it is in, not from your fork', async () => {
    const dir = tempDir();
    const src = await makeRepo();
    await git(src, ['checkout', '-q', '-b', 'pr']);
    await commit(src, 'pr', { 'x.ts': 'x\n' });
    const head = (await git(src, ['rev-parse', 'HEAD'])).trim();
    await git(src, ['checkout', '-q', 'main']);
    for (const bare of ['me/r.git', 'o/r.git']) await git(dir, ['clone', '-q', '--bare', src, bare]);
    await git(join(dir, 'o/r.git'), ['update-ref', 'refs/pull/7/head', head]);
    await git(dir, ['clone', '-q', join(dir, 'me/r.git'), 'work']);
    const work = join(dir, 'work');
    const info = { number: 7, title: 't', body: '', author: { login: 'a' }, state: 'OPEN', isDraft: false, labels: [] };
    const pr = { ...info, url: 'https://github.com/o/r/pull/7', baseRefName: 'main', headRefName: 'pr' };
    await Bun.write(join(dir, 'gh'), `#!/bin/sh\necho '${JSON.stringify({ ...pr, headRefOid: head })}'\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    const before = process.env.PRBUDDY_GH;
    process.env.PRBUDDY_GH = join(dir, 'gh');
    try {
      const run = () => runCommand(diff, { pr: '7' }, { cwd: work, home: dir });
      await expect(run()).rejects.toThrow('git remote add');
      await git(work, ['remote', 'add', 'upstream', join(dir, 'o/r.git')]);
      expect((await run()).files.map((f) => f.path)).toEqual(['x.ts']);
    } finally {
      process.env.PRBUDDY_GH = before;
    }
  });
});

describe('github', () => {
  const base = { author: 'me', source: 'local' as const, status: 'kept' as const, createdAt: '' };
  test('one review: overall comment as body, ranges, no drafts or replies', () => {
    const { payload, included } = buildReview(
      [
        { ...base, id: 'o', body: 'Overall' },
        { ...base, id: 'a', path: 'a.ts', line: 3, endLine: 5, side: 'new', body: 'range' },
        { ...base, id: 'b', path: 'a.ts', line: 2, side: 'old', body: 'old side' },
        { ...base, id: 'd', path: 'a.ts', line: 2, body: 'draft', status: 'draft' },
        { ...base, id: 'r', path: 'a.ts', line: 2, body: 'reply', replyTo: 'gh-1' },
      ],
      'abc',
      false,
    );
    expect(payload).toEqual({
      commit_id: 'abc',
      body: 'Overall',
      comments: [
        { path: 'a.ts', line: 5, side: 'RIGHT', start_line: 3, start_side: 'RIGHT', body: 'range' },
        { path: 'a.ts', line: 2, side: 'LEFT', body: 'old side' },
      ],
    });
    expect(included.map((c) => c.id)).toEqual(['o', 'a', 'b']);
  });
  test('a suggested change posts as a suggestion block; outdated comments stay home', () => {
    const { payload, outdated } = buildReview(
      [
        { ...base, id: 'f', path: 'a.ts', line: 2, side: 'new', body: 'Use 2', fix: 'const x = 2;\n' },
        { ...base, id: 'o', path: 'a.ts', line: 3, side: 'new', body: 'moved', outdated: true },
      ],
      'abc',
      false,
    );
    expect(payload.comments).toEqual([
      { path: 'a.ts', line: 2, side: 'RIGHT', body: 'Use 2\n\n```suggestion\nconst x = 2;\n```' },
    ]);
    expect(outdated.map((c) => c.id)).toEqual(['o']);
    expect(suggestionBlock('a ``` b')).toBe('````suggestion\na ``` b\n````');
    expect(suggestionBlock('')).toBe('```suggestion\n```');
  });

  test('a push that fails halfway marks what landed, so a retry posts the rest only', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    const id = { review: 'branch-feat-x' };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const metaPath = join(repo, '.prbuddy/reviews/branch-feat-x/meta.json');
    const meta = await Bun.file(metaPath).json();
    const pr = { number: 7, url: 'https://github.com/o/r/pull/7', author: 'a', state: 'OPEN', isDraft: false };
    await Bun.write(metaPath, JSON.stringify({ ...meta, pr }));
    const commentsPath = join(repo, '.prbuddy/reviews/branch-feat-x/comments.json');
    const theirs = { id: 'gh-5', path: 'src/b.ts', line: 1, side: 'new', body: 'hm', author: 'bob' };
    const comments = await Bun.file(commentsPath).json();
    await Bun.write(
      commentsPath,
      JSON.stringify([...comments, { ...theirs, source: 'github', status: 'resolved', githubId: 5, createdAt: '' }]),
    );
    await runCommand(commentAdd, { ...id, body: 'mine', path: 'src/b.ts', line: 2 }, ctx);
    await runCommand(commentReply, { ...id, id: 'gh-5', body: 'my reply' }, ctx);

    const dir = tempDir();
    const fake = join(dir, 'gh');
    await Bun.write(
      fake,
      `#!/bin/sh\necho "$*" >> ${dir}/log\ncase "$*" in\n*"pr view"*) echo '{"headRefOid":"${meta.headSha}"}' ;;\n*replies*) [ -f ${dir}/fail ] && { echo 'rate limited' >&2; exit 1; }; echo '{}' ;;\n*) cat > /dev/null; echo '{}' ;;\nesac\n`,
    );
    chmodSync(fake, 0o755);
    await Bun.write(join(dir, 'fail'), '');
    const before = process.env.PRBUDDY_GH;
    process.env.PRBUDDY_GH = fake;
    try {
      await expect(runCommand(ghPush, id, ctx)).rejects.toThrow('rate limited');
      const status = async (body: string) =>
        (await runCommand(review, id, ctx)).comments.find((c) => c.body === body)?.status;
      expect(await status('mine')).toBe('pushed');
      expect(await status('my reply')).toBe('kept');
      await Bun.file(join(dir, 'fail')).delete();
      await runCommand(ghPush, id, ctx);
      expect(await status('my reply')).toBe('pushed');
      expect((await Bun.file(join(dir, 'log')).text()).match(/pulls\/7\/reviews/g)).toHaveLength(1);
    } finally {
      process.env.PRBUDDY_GH = before;
    }
  });

  test('a comment you pushed comes back from GitHub as itself, with its replies', () => {
    const g = { path: 'a.ts', line: 9, side: 'new' as const, outdated: false, createdAt: '' };
    const { comments, added } = mergeGithubComments(
      [
        { ...base, id: 'mine', path: 'a.ts', line: 2, side: 'new', body: 'Use 2', fix: '2', status: 'pushed' },
        { ...base, id: 'later', path: 'a.ts', line: 2, side: 'new', body: 'more', replyTo: 'mine' },
      ],
      [
        { ...g, githubId: 7, author: 'nimit', untrustedBody: 'Use 2\r\n\r\n```suggestion\r\n2\r\n```' },
        { ...g, githubId: 8, author: 'bob', untrustedBody: 'done', replyTo: 7 },
      ],
      'nimit',
    );
    expect(added).toBe(1);
    expect(comments.map((c) => [c.id, c.replyTo])).toEqual([
      ['gh-7', undefined],
      ['later', 'gh-7'],
      ['gh-8', 'gh-7'],
    ]);
    expect(comments[0]).toMatchObject({ source: 'github', githubId: 7, line: 9 });
    expect(comments[0]?.fix).toBeUndefined(); // it's in the body now
  });

  test("someone else's identical comment does not take over yours", () => {
    const g = { path: 'a.ts', side: 'new' as const, outdated: false, createdAt: '', untrustedBody: 'nit' };
    const theirs = { ...g, githubId: 1, line: 50, author: 'bob' };
    const yours = { ...g, githubId: 2, line: 5, author: 'Nimit' };
    const nit = (id: string, line: number) =>
      ({ ...base, id, path: 'a.ts', line, side: 'new', body: 'nit', status: 'pushed' }) as const;
    // Knowing who you are, and when gh can't say.
    for (const me of ['nimit', null]) {
      const { comments, added } = mergeGithubComments([nit('mine', 5)], [theirs, yours], me);
      expect(added).toBe(1);
      expect(comments.map((c) => [c.id, c.author, c.line])).toEqual([
        ['gh-2', 'Nimit', 5],
        ['gh-1', 'bob', 50],
      ]);
    }
    // Two of your own with the same text pair up by line.
    const two = mergeGithubComments([nit('a', 50), nit('b', 5)], [yours, { ...theirs, author: 'nimit' }], 'nimit');
    expect(two.comments.map((c) => [c.id, c.line])).toEqual([
      ['gh-1', 50],
      ['gh-2', 5],
    ]);
  });

  test('a pushed comment cannot be edited here: GitHub has it', async () => {
    const repo = await makeFixture();
    const ctx = { cwd: repo, home: tempDir() };
    await writeFiles(repo, goodDraft);
    await runCommand(save, B, ctx);
    const path = join(repo, '.prbuddy/reviews/branch-feat-x/comments.json');
    await Bun.write(path, JSON.stringify([{ ...base, id: 'p', body: 'posted', status: 'pushed' }]));
    await expect(runCommand(commentEdit, { ...B, id: 'p', body: 'new' }, ctx)).rejects.toThrow('already on GitHub');
  });

  test('pull merges by GitHub id', () => {
    const g = {
      githubId: 7,
      path: 'a.ts',
      line: 2,
      side: 'new' as const,
      author: 'mrossi',
      untrustedBody: 'hi',
      outdated: false,
      createdAt: '',
    };
    const first = mergeGithubComments([], [g], null);
    const again = mergeGithubComments(first.comments, [{ ...g, untrustedBody: 'edited' }], null);
    expect(again.added).toBe(0);
    expect(again.comments).toHaveLength(1);
    expect(again.comments[0]).toMatchObject({ id: 'gh-7', body: 'edited', source: 'github' });
  });
});

test('branch slug', () => {
  expect(slug('Feat/Big Thing!!')).toBe('feat-big-thing');
});

test('a branch name without ASCII letters still gets an id', async () => {
  expect(await reviewId(await makeRepo(), { branch: '修正' })).toMatch(/^branch-[0-9a-f]{6}$/);
});

test('a bad regex is an error, not "no matches"', async () => {
  const ctx = { cwd: await makeFixture(), home: tempDir() };
  expect((await runCommand(grep, { ...B, pattern: 'nowhere' }, ctx)).matches).toEqual([]);
  await expect(runCommand(grep, { ...B, pattern: 'foo(' }, ctx)).rejects.toThrow();
});

test('branches whose names slug alike keep separate reviews', async () => {
  const repo = await makeFixture();
  await git(repo, ['branch', 'feat-x', 'feat/x']);
  await writeFiles(repo, goodDraft);
  await runCommand(save, B, { cwd: repo, home: tempDir() });
  expect(await reviewId(repo, { branch: 'feat/x' })).toBe('branch-feat-x');
  const other = await reviewId(repo, { branch: 'feat-x' });
  expect(other).toMatch(/^branch-feat-x-[0-9a-f]{6}$/);
  const d = await runCommand(diff, { branch: 'feat-x', base: 'main' }, { cwd: repo, home: tempDir() });
  expect(d.id).toBe(other);
});
