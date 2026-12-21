import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { allowCommand, decide } from '@/agent/adapter';
import { claudeExecutable } from '@/agent/claude';
import { allowedTools } from '@/agent/claude-cli';
import { runCommand } from '@/commands/define';
import { diff } from '@/commands/diff';
import { review } from '@/commands/review';
import { save } from '@/commands/save';
import { parseDiff } from '@/core/diff';
import { git } from '@/core/git';
import { buildReview, mergeGithubComments } from '@/core/github';
import { parseRules } from '@/core/rules';
import { slug } from '@/core/target';
import { checkCommentRange, parseWalkthrough } from '@/core/walkthrough';
import { commit, goodDraft, makeFixture, tempDir, writeFiles } from '@/testing';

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
    await commit(repo, 'sneaky', { 'REVIEW.md': '# none\n', 'src/gen.ts': '// @generated\nexport {};\n' });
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
    expect(runCommand(diff, B, ctx)).rejects.toThrow('too big');
    const r = await runCommand(diff, { ...B, force: true }, ctx);
    expect(r.size.mode).toBe('area');
    expect(r.size.areas?.[0]?.area).toBe('src/**');
  });
});

describe('comment ranges', () => {
  const [f] = parseDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,1 +1,3 @@\n a\n+b\n+c\n');
  test('a range inside the diff passes', () => expect(checkCommentRange(f, 'x', 'new', 1, 3)).toBeNull());
  test('a backwards range is rejected, even when its lines are in the diff', () => {
    expect(checkCommentRange(f, 'x', 'new', 3, 1)).toContain('before line');
    expect(checkCommentRange(f, 'x', 'new', 500, 1)).toContain('before line');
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
  test('ask is read-only', () => {
    expect(decide('ask', root, 'Read', { file_path: '/etc/passwd' }).allow).toBe(true);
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
    const first = mergeGithubComments([], [g]);
    const again = mergeGithubComments(first.comments, [{ ...g, untrustedBody: 'edited' }]);
    expect(again.added).toBe(0);
    expect(again.comments).toHaveLength(1);
    expect(again.comments[0]).toMatchObject({ id: 'gh-7', body: 'edited', source: 'github' });
  });
});

test('branch slug', () => {
  expect(slug('Feat/Big Thing!!')).toBe('feat-big-thing');
});
