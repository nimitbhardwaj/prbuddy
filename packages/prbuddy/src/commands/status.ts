import { join } from 'node:path';
import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview } from '@/commands/shared';
import { ghJson } from '@/core/gh';
import { revParse } from '@/core/git';
import { loadComments, loadProgress, readText } from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';
import { parseWalkthrough } from '@/core/walkthrough';

/** Current head of the target, to tell whether new commits landed since the review. Null if unknown. */
export async function currentHead(root: string, meta: { kind: string; headRef: string; pr?: { url: string } }) {
  if (meta.kind === 'branch') return revParse(root, meta.headRef);
  if (!meta.pr) return null;
  return ghJson<{ headRefOid: string }>(root, ['pr', 'view', meta.pr.url, '--json', 'headRefOid'])
    .then((r) => r.headRefOid)
    .catch(() => null);
}

export const status = defineCommand({
  name: 'status',
  description: 'Title, read progress, comment counts, and whether the head moved since the review',
  args: z.object(targetShape),
  options: targetOptions,
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const { walkthrough } = parseWalkthrough((await readText(join(r.dir, 'walkthrough.md'))) ?? '');
    const progress = await loadProgress(root, r.id);
    const comments = await loadComments(root, r.id);
    const head = await currentHead(root, r.meta);
    const count = (pred: (c: (typeof comments)[number]) => boolean) => comments.filter(pred).length;
    return {
      id: r.id,
      title: r.meta.title,
      stops: { read: progress.readStops.length, total: walkthrough.stops.length },
      files: { reviewed: progress.reviewedFiles.length, total: r.files.length },
      comments: {
        drafts: count((c) => c.status === 'draft'),
        kept: count((c) => c.status === 'kept'),
        pushed: count((c) => c.status === 'pushed'),
        github: count((c) => c.source === 'github'),
      },
      headMoved: head !== null && head !== r.meta.headSha,
    };
  },
  format: (s) =>
    [
      `${s.id}: ${s.title}`,
      `${s.stops.read}/${s.stops.total} stops read · ${s.files.reviewed}/${s.files.total} files reviewed`,
      `comments: ${s.comments.kept} kept, ${s.comments.drafts} drafts, ${s.comments.pushed} pushed, ${s.comments.github} from GitHub`,
      ...(s.headMoved ? ['New commits since this review: regenerate it.'] : []),
    ].join('\n'),
});
