import { join } from 'node:path';
import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo } from '@/commands/shared';
import { ghJson } from '@/core/gh';
import { git } from '@/core/git';
import { listReviewIds, loadMeta, loadProgress, readText, reviewDir } from '@/core/store';
import { branchId } from '@/core/target';
import { parseWalkthrough } from '@/core/walkthrough';

interface GhListPr {
  number: number;
  title: string;
  url: string;
  author: { login: string };
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  additions: number;
  deletions: number;
  isDraft: boolean;
  updatedAt: string;
}

const PR_FIELDS = 'number,title,url,author,headRefName,baseRefName,headRefOid,additions,deletions,isDraft,updatedAt';

async function savedReviews(root: string) {
  const ids = await listReviewIds(root);
  const out = await Promise.all(
    ids.map(async (id) => {
      try {
        const meta = await loadMeta(root, id);
        const { walkthrough } = parseWalkthrough((await readText(join(reviewDir(root, id), 'walkthrough.md'))) ?? '');
        const progress = await loadProgress(root, id);
        return {
          id,
          title: meta.title,
          headSha: meta.headSha,
          createdAt: meta.createdAt,
          read: progress.readStops.length,
          stops: walkthrough.stops.length,
        };
      } catch {
        return null; // a half-written or foreign folder
      }
    }),
  );
  return out.filter((r) => r !== null);
}

async function branches(root: string) {
  const out = await git(root, [
    'for-each-ref',
    '--sort=-committerdate',
    '--count=40',
    '--format=%(refname:short)%09%(objectname)%09%(committerdate:iso-strict)%09%(subject)',
    'refs/heads',
  ]);
  return Promise.all(
    out
      .split('\n')
      .filter(Boolean)
      .map(async (l) => {
        const [name = '', sha = '', date = '', subject = ''] = l.split('\t');
        return { name, id: await branchId(root, name), headSha: sha, updatedAt: date, untrustedSubject: subject };
      }),
  );
}

const toPr = (p: GhListPr) => ({
  number: p.number,
  id: `pr-${p.number}`,
  title: p.title,
  url: p.url,
  author: p.author.login,
  headRef: p.headRefName,
  baseRef: p.baseRefName,
  headSha: p.headRefOid,
  additions: p.additions,
  deletions: p.deletions,
  isDraft: p.isDraft,
  updatedAt: p.updatedAt,
});

export const list = defineCommand({
  name: 'list',
  description: 'Saved reviews, open PRs, PRs requesting your review, and local branches',
  args: z.object({}),
  async run(_args, ctx) {
    const { root } = await openRepo(ctx);
    const prs = (search?: string) =>
      ghJson<GhListPr[]>(root, [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '50',
        '--json',
        PR_FIELDS,
        ...(search ? ['--search', search] : []),
      ]).then((l) => l.map(toPr));
    const [open, requested] = await Promise.allSettled([prs(), prs('review-requested:@me')]);
    const ghError = open.status === 'rejected' ? (open.reason as Error).message : null;
    return {
      reviews: await savedReviews(root),
      openPrs: open.status === 'fulfilled' ? open.value : [],
      requested: requested.status === 'fulfilled' ? requested.value : [],
      branches: await branches(root),
      ghError,
    };
  },
  format(r) {
    const lines = ['Reviews:', ...r.reviews.map((x) => `  ${x.id}  ${x.title}  (${x.read}/${x.stops} read)`)];
    lines.push('Requested from you:', ...r.requested.map((p) => `  #${p.number}  ${p.title}  (${p.author})`));
    lines.push('Open PRs:', ...r.openPrs.map((p) => `  #${p.number}  ${p.title}  (${p.author})`));
    if (r.ghError) lines.push(`  (${r.ghError})`);
    lines.push('Branches:', ...r.branches.slice(0, 10).map((b) => `  ${b.name}`));
    return lines.join('\n');
  },
});
