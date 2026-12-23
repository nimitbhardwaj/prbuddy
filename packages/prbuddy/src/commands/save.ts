import { join } from 'node:path';
import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { changeIndex, openRepo } from '@/commands/shared';
import { type Change, findInjection, loadChange } from '@/core/change';
import { type DiffFile, parseDiff, remapLine } from '@/core/diff';
import { PrbuddyError } from '@/core/errors';
import { diffPatch, revParse } from '@/core/git';
import {
  type Comment,
  clearDraft,
  draftDir,
  ensurePrbuddyDir,
  loadComments,
  loadMeta,
  loadProgress,
  type Meta,
  newId,
  pinnedTarget,
  readText,
  reviewDir,
  saveComments,
  withLock,
  writeAtomic,
  writeJson,
} from '@/core/store';
import { resolveTarget, reviewId, targetOptions, targetShape } from '@/core/target';
import {
  checkCommentRange,
  formatProblems,
  type Problem,
  type Suggestion,
  validateBrief,
  validateSuggestions,
  validateWalkthrough,
} from '@/core/walkthrough';

function metaOf(change: Change): Meta {
  const { target } = change;
  return {
    id: target.id,
    kind: target.kind,
    title: target.title,
    headRef: target.headRef,
    baseRef: target.baseRef,
    baseSha: target.baseSha,
    headSha: target.headSha,
    mergeBase: target.mergeBase,
    ...(target.pr
      ? {
          pr: {
            number: target.pr.number,
            url: target.pr.url,
            author: target.pr.author,
            state: target.pr.state,
            isDraft: target.pr.isDraft,
          },
        }
      : {}),
    aiAssisted: { commits: change.commits.filter((c) => c.aiAssisted).length, total: change.commits.length },
    skipped: Object.fromEntries(change.files.filter((f) => f.skipped).map((f) => [f.path, f.skipped ?? 'generated'])),
    injection: findInjection(change),
    rulesEdited: change.files.some((f) => f.path === 'REVIEW.md'),
    createdAt: new Date().toISOString(),
  };
}

/** What changed between two commits (the last saved review's and this one's), per file. Null if the old one is gone. */
async function changesSince(root: string, from: string, to: string): Promise<DiffFile[] | null> {
  const patch = await diffPatch(root, from, to, 0).catch(() => null);
  return patch === null ? null : parseDiff(patch);
}

/** What moved since the last save: the head (new-side lines) and the merge base (old-side lines). */
interface Since {
  head: DiffFile[] | null;
  base: DiffFile[] | null;
}

/** Moves a comment along with the lines it's on; false when those lines themselves changed. */
function follow(c: Comment, since: Since, files: Map<string, DiffFile>): boolean {
  const inHead = since.head?.find((x) => (x.oldPath ?? x.path) === c.path);
  if (inHead) c.path = inHead.path;
  if (!c.path || !c.line) return true;
  if (c.side === 'old' && !since.base) return false; // the old merge base is gone: nothing says where the line went
  const basePath = files.get(c.path)?.oldPath ?? c.path;
  const f = c.side === 'old' ? since.base?.find((x) => x.path === basePath) : inHead;
  if (!f) return true;
  const line = remapLine(f, c.line);
  const end = c.endLine ? remapLine(f, c.endLine) : line;
  if (line === null || end === null) return false;
  Object.assign(c, { line }, c.endLine ? { endLine: end } : {});
  return true;
}

/**
 * Regenerating keeps your comments: old suggestion drafts are replaced by the new ones, except those you replied to
 * (your reply would lose its thread). After new commits, comments move with their lines; a comment whose lines
 * changed or left the diff is outdated, for good (like GitHub's).
 */
function mergeComments(existing: Comment[], suggestions: Suggestion[], change: Change, since: Since): Comment[] {
  const files = new Map(change.files.map((f) => [f.path, f]));
  const answered = new Set(existing.map((c) => c.replyTo));
  const kept = existing.filter((c) => c.source !== 'suggestion' || c.status !== 'draft' || answered.has(c.id));
  for (const c of kept) {
    if (!c.path || !c.line || c.source === 'github') continue;
    const followed = follow(c, since, files);
    const offDiff = checkCommentRange(files.get(c.path), c.path, c.side ?? 'new', c.line, c.endLine) !== null;
    c.outdated = c.outdated || !followed || offDiff;
  }
  const now = new Date().toISOString();
  const fresh: Comment[] = suggestions.map((s) => ({
    id: newId(),
    path: s.path,
    line: s.line,
    ...(s.endLine ? { endLine: s.endLine } : {}),
    side: s.side,
    body: s.body,
    author: 'claude',
    source: 'suggestion',
    status: 'draft',
    suggestion: { kind: s.kind, why: s.why, confidence: s.confidence },
    ...(s.fix !== undefined ? { fix: s.fix } : {}),
    createdAt: now,
  }));
  return [...kept, ...fresh];
}

export const save = defineCommand({
  name: 'save',
  description: 'Validate .prbuddy/reviews/<id>/draft/{brief.md,walkthrough.md,suggestions.json} and store the review',
  args: z.object(targetShape),
  options: targetOptions,
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    const id = await reviewId(repo.root, args);
    const target = (await pinnedTarget(repo.root, id)) ?? (await resolveTarget(repo.root, args, repo.config));
    const change = await loadChange(repo.root, target);
    const index = await changeIndex(repo.root, change);
    const draft = draftDir(repo.root, change.target.id);
    const [brief, walkthroughMd, suggestionsJson] = await Promise.all([
      readText(join(draft, 'brief.md')),
      readText(join(draft, 'walkthrough.md')),
      readText(join(draft, 'suggestions.json')),
    ]);
    const problems: Problem[] = [];
    if (brief === null)
      problems.push({ file: 'brief.md', line: 1, message: `missing: write ${join(draft, 'brief.md')}` });
    if (walkthroughMd === null) {
      problems.push({ file: 'walkthrough.md', line: 1, message: `missing: write ${join(draft, 'walkthrough.md')}` });
    }
    if (brief !== null) problems.push(...validateBrief(brief, index));
    const wt = walkthroughMd === null ? null : validateWalkthrough(walkthroughMd, index);
    if (wt) problems.push(...wt.problems);
    const sg = validateSuggestions(suggestionsJson ?? '[]', index);
    problems.push(...sg.problems);
    if (problems.length > 0 || !wt || brief === null || walkthroughMd === null) {
      throw new PrbuddyError(
        'invalid',
        `the draft has problems; fix them and run save again:\n${formatProblems(problems).join('\n')}`,
      );
    }

    await ensurePrbuddyDir(repo.root);
    const dir = reviewDir(repo.root, change.target.id);
    const stopIds = new Set(wt.walkthrough.stops.map((s) => s.id));
    const changed = new Set(change.files.map((f) => f.path));
    await withLock(dir, async () => {
      const old = await loadMeta(repo.root, change.target.id).catch(() => null);
      const moved = old !== null && old.headSha !== change.target.headSha;
      const since = moved ? await changesSince(repo.root, old.headSha, change.target.headSha) : null;
      const rebased = old !== null && old.mergeBase !== change.target.mergeBase;
      const base = rebased ? await changesSince(repo.root, old.mergeBase, change.target.mergeBase) : [];
      // Read and reviewed marks don't survive new commits to their file: you haven't seen those lines yet.
      const touched = new Set(since?.flatMap((f) => [f.path, f.oldPath ?? f.path]) ?? []);
      const fresh = (path: string) => !touched.has(path);
      const progress = await loadProgress(repo.root, change.target.id);
      const existing = await loadComments(repo.root, change.target.id);
      const comments = mergeComments(existing, sg.suggestions, change, { head: since, base });
      await Promise.all([
        writeJson(join(dir, 'meta.json'), {
          ...metaOf(change),
          // A branch has no title of its own: use the walkthrough's.
          ...(change.target.pr ? {} : { title: wt.walkthrough.title }),
          ...(since
            ? { since: { headSha: old?.headSha, files: [...changed].filter((p) => touched.has(p)) } }
            : !moved && old?.since
              ? { since: old.since }
              : {}),
        }),
        writeAtomic(join(dir, 'brief.md'), brief),
        writeAtomic(join(dir, 'walkthrough.md'), walkthroughMd),
        writeJson(join(dir, 'suggestions.json'), sg.suggestions),
        writeAtomic(join(dir, 'diff.patch'), change.patch),
        saveComments(repo.root, change.target.id, comments),
        writeJson(join(dir, 'progress.json'), {
          readStops: progress.readStops.filter((s) => stopIds.has(s) && fresh(s.replace(/:\d+-\d+$/, ''))),
          reviewedFiles: progress.reviewedFiles.filter((p) => changed.has(p) && fresh(p)),
        }),
      ]);
    });
    await clearDraft(repo.root, change.target.id);
    const { pr, headRef, headSha } = change.target;
    const live = await revParse(repo.root, pr ? `refs/prbuddy/pr/${pr.number}` : headRef);
    return {
      id: change.target.id,
      title: wt.walkthrough.title,
      stops: wt.walkthrough.stops.length,
      suggestions: sg.suggestions.length,
      warnings: [
        ...change.target.warnings,
        ...(live && live !== headSha
          ? [
              `saved the commit \`prbuddy diff\` showed (${headSha.slice(0, 7)}); ${headRef} is at ${live.slice(0, 7)} now: regenerate for the new commits`,
            ]
          : []),
      ],
    };
  },
  format: (r) =>
    [
      `prbuddy: saved review ${r.id}: ${r.stops} stops, ${r.suggestions} suggestions`,
      ...r.warnings.map((w) => `warning: ${w}`),
      'Open it with: prbuddy web (or prbuddy tui)',
    ].join('\n'),
});
