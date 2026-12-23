import { join } from 'node:path';
import type { Context } from '@/commands/define';
import type { Change } from '@/core/change';
import { type Config, loadConfig } from '@/core/config';
import { type DiffFile, parseDiff } from '@/core/diff';
import { git, repoRoot, revParse } from '@/core/git';
import { loadMeta, type Meta, pinnedTarget, readText, reviewDir } from '@/core/store';
import { prNumber, resolveTarget, reviewId, type TargetArgs } from '@/core/target';
import type { ChangeIndex } from '@/core/walkthrough';

export interface Repo {
  root: string;
  config: Config;
}

export async function openRepo(ctx: Context): Promise<Repo> {
  const root = await repoRoot(ctx.cwd);
  return { root, config: await loadConfig(root, ctx.home) };
}

type ReviewFile = DiffFile & { skipped?: 'review-md' | 'generated' };

export interface StoredReview {
  id: string;
  dir: string;
  meta: Meta;
  files: ReviewFile[];
}

/** A saved review and the diff it was validated against. */
export async function openReview(root: string, args: TargetArgs): Promise<StoredReview> {
  const id = await reviewId(root, args);
  const meta = await loadMeta(root, id);
  const dir = reviewDir(root, id);
  const files = parseDiff((await readText(join(dir, 'diff.patch'))) ?? '').map((f) => {
    const skipped = meta.skipped[f.path];
    return skipped ? { ...f, skipped } : f;
  });
  return { id, dir, meta, files };
}

async function headPaths(root: string, sha: string): Promise<Set<string>> {
  return new Set((await git(root, ['ls-tree', '-r', '--name-only', sha])).split('\n').filter(Boolean));
}

export async function changeIndex(root: string, change: Change): Promise<ChangeIndex> {
  return {
    files: new Map(change.files.map((f) => [f.path, f])),
    headPaths: await headPaths(root, change.target.headSha),
  };
}

/**
 * The commit `prbuddy show|grep` read: the one Ask pins ($PRBUDDY_HEAD), else the one `prbuddy diff` resolved
 * for the review being written, else the saved review's, else the fetched PR ref or the branch.
 */
export async function headSha(repo: Repo, args: TargetArgs): Promise<string> {
  if (process.env.PRBUDDY_HEAD) return process.env.PRBUDDY_HEAD;
  try {
    const id = await reviewId(repo.root, args);
    return (await pinnedTarget(repo.root, id))?.headSha ?? (await loadMeta(repo.root, id)).headSha;
  } catch {
    // no review yet
  }
  if (args.pr) {
    const fetched = await revParse(repo.root, `refs/prbuddy/pr/${prNumber(args.pr)}`);
    if (fetched) return fetched;
  }
  if (args.pr || args.review) return (await resolveTarget(repo.root, args, repo.config)).headSha;
  const sha = await revParse(repo.root, args.branch ?? 'HEAD');
  if (!sha) throw new Error(`no branch named ${args.branch}`);
  return sha;
}
