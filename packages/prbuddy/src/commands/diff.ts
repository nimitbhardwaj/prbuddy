import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo } from '@/commands/shared';
import { findInjection, loadChange, sizeOf } from '@/core/change';
import { numberedDiff } from '@/core/diff';
import { PrbuddyError } from '@/core/errors';
import { pullGithubComments } from '@/core/github';
import { ensurePrbuddyDir, loadMeta, pinTarget } from '@/core/store';
import { resolveTarget, reviewId, type Target, type TargetArgs, targetOptions, targetShape } from '@/core/target';

/** The saved review's target, at the commit Ask pinned: no fetch, and the live branch doesn't matter. */
async function askedTarget(root: string, args: TargetArgs, headSha: string): Promise<Target> {
  const { pr, ...meta } = await loadMeta(root, await reviewId(root, args));
  return { ...meta, headSha, ...(pr ? { pr: { ...pr, labels: [], untrustedBody: '' } } : {}), warnings: [] };
}

export const diff = defineCommand({
  name: 'diff',
  description: 'The change with line numbers, PR info, REVIEW.md rules and skipped files (for agents)',
  args: z.object({
    ...targetShape,
    path: z.string().optional(),
    force: z.boolean().default(false),
  }),
  options: [
    ...targetOptions,
    { flags: '--path <glob>', description: 'only files matching this glob (area mode)' },
    { flags: '--force', description: 'run even when the change is too big to review well' },
  ],
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    const asked = process.env.PRBUDDY_HEAD;
    const change = await loadChange(
      repo.root,
      asked ? await askedTarget(repo.root, args, asked) : await resolveTarget(repo.root, args, repo.config),
    );
    // Ask only reads: pinning here could change the commit under a Generate running for the same review.
    if (!asked) {
      await ensurePrbuddyDir(repo.root);
      await pinTarget(repo.root, change.target);
    }
    const numbered = new Map(change.files.filter((f) => !f.skipped).map((f) => [f.path, numberedDiff(f)]));
    const size = sizeOf(
      change,
      repo.config,
      [...numbered.values()].reduce((n, d) => n + d.length, 0),
    );
    if (size.reviewedLines > repo.config.bigChange.hardStopLines && !args.force) {
      throw new PrbuddyError(
        'invalid',
        `too big to review well (${size.reviewedLines} changed lines); split the PR or add Skip rules to REVIEW.md, or pass --force`,
      );
    }
    const glob = args.path ? new Bun.Glob(args.path) : null;
    const { target } = change;
    return {
      id: target.id,
      draft: `.prbuddy/reviews/${target.id}/draft`,
      target: {
        kind: target.kind,
        title: target.title,
        headRef: target.headRef,
        baseRef: target.baseRef,
        baseSha: target.baseSha,
        headSha: target.headSha,
        mergeBase: target.mergeBase,
        pr: target.pr
          ? {
              number: target.pr.number,
              url: target.pr.url,
              author: target.pr.author,
              state: target.pr.state,
              isDraft: target.pr.isDraft,
              labels: target.pr.labels,
            }
          : undefined,
      },
      untrustedPrBody: target.pr?.untrustedBody,
      untrustedCommits: change.commits.map((c) => ({ sha: c.sha, subject: c.untrustedSubject })),
      untrustedComments: target.pr ? await pullGithubComments(repo.root, target.pr.url).catch(() => []) : [],
      aiAssisted: { commits: change.commits.filter((c) => c.aiAssisted).length, total: change.commits.length },
      rules: change.rules.text,
      skipped: change.files.filter((f) => f.skipped).map((f) => ({ path: f.path, reason: f.skipped })),
      rulesEdited: change.files.some((f) => f.path === 'REVIEW.md'),
      possibleInjection: findInjection(change),
      size,
      warnings: target.warnings,
      files: change.files
        .filter((f) => !f.skipped && (!glob || glob.match(f.path)))
        .map((f) => ({
          path: f.path,
          ...(f.oldPath ? { oldPath: f.oldPath } : {}),
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          ...(f.binary ? { binary: true } : {}),
          diff: numbered.get(f.path) ?? '',
        })),
    };
  },
  format(r) {
    const head = [
      `${r.target.pr ? `PR #${r.target.pr.number}` : r.target.headRef}: ${r.target.title}`,
      `${r.target.headRef} → ${r.target.baseRef}  ${r.size.files} files, ${r.size.changedLines} changed lines (${r.skipped.length} skipped)`,
      ...r.warnings.map((w) => `warning: ${w}`),
    ];
    return [
      ...head,
      '',
      ...r.files.map((f) => `── ${f.path} (${f.status}, +${f.additions} −${f.deletions})\n${f.diff}`),
    ].join('\n');
  },
});
