import { join } from 'node:path';
import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { changeIndex, openRepo } from '@/commands/shared';
import { type Change, findInjection, loadChange } from '@/core/change';
import { diffLines } from '@/core/diff';
import { PrbuddyError } from '@/core/errors';
import {
  type Comment,
  clearDraft,
  draftDir,
  ensurePrbuddyDir,
  loadComments,
  loadProgress,
  type Meta,
  newId,
  readText,
  reviewDir,
  saveComments,
  withLock,
  writeAtomic,
  writeJson,
} from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';
import {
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

/**
 * Regenerating keeps your comments: old suggestion drafts are replaced by the new ones, and comments whose
 * lines left the diff are marked outdated.
 */
function mergeComments(existing: Comment[], suggestions: Suggestion[], change: Change): Comment[] {
  const files = new Map(change.files.map((f) => [f.path, f]));
  const kept = existing.filter((c) => !(c.source === 'suggestion' && c.status === 'draft'));
  for (const c of kept) {
    if (!c.path || !c.line || c.source === 'github') continue;
    const f = files.get(c.path);
    c.outdated = !f || !diffLines(f, c.side ?? 'new').has(c.line);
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
    const change = await loadChange(repo.root, args, repo.config);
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
      const progress = await loadProgress(repo.root, change.target.id);
      const comments = mergeComments(await loadComments(repo.root, change.target.id), sg.suggestions, change);
      await Promise.all([
        // A branch has no title of its own: use the walkthrough's.
        writeJson(join(dir, 'meta.json'), {
          ...metaOf(change),
          ...(change.target.pr ? {} : { title: wt.walkthrough.title }),
        }),
        writeAtomic(join(dir, 'brief.md'), brief),
        writeAtomic(join(dir, 'walkthrough.md'), walkthroughMd),
        writeJson(join(dir, 'suggestions.json'), sg.suggestions),
        writeAtomic(join(dir, 'diff.patch'), change.patch),
        saveComments(repo.root, change.target.id, comments),
        writeJson(join(dir, 'progress.json'), {
          readStops: progress.readStops.filter((s) => stopIds.has(s)),
          reviewedFiles: progress.reviewedFiles.filter((p) => changed.has(p)),
        }),
      ]);
    });
    await clearDraft(repo.root, change.target.id);
    return {
      id: change.target.id,
      title: wt.walkthrough.title,
      stops: wt.walkthrough.stops.length,
      suggestions: sg.suggestions.length,
      warnings: change.target.warnings,
    };
  },
  format: (r) =>
    [
      `prbuddy: saved review ${r.id}: ${r.stops} stops, ${r.suggestions} suggestions`,
      ...r.warnings.map((w) => `warning: ${w}`),
      'Open it with: prbuddy web',
    ].join('\n'),
});
