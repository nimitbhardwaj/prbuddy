import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { threadSchema } from '@/agent/ask';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview } from '@/commands/shared';
import { loadComments, loadProgress, progressSchema, readText, withLock, writeJson } from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';
import { parseWalkthrough } from '@/core/walkthrough';

/** Everything a face needs to show one review. */
export const review = defineCommand({
  name: 'review',
  description: 'A saved review: brief, walkthrough outline and stops, files, comments, progress, ask threads',
  args: z.object(targetShape),
  options: targetOptions,
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const walkthroughMd = (await readText(join(r.dir, 'walkthrough.md'))) ?? '';
    const { walkthrough } = parseWalkthrough(walkthroughMd);
    const askDir = join(r.dir, 'ask');
    const threadFiles = await readdir(askDir).catch(() => [] as string[]);
    const threads = await Promise.all(
      threadFiles
        .filter((f) => f.endsWith('.json'))
        .map(async (f) => threadSchema.parse(await Bun.file(join(askDir, f)).json())),
    );
    return {
      meta: r.meta,
      brief: (await readText(join(r.dir, 'brief.md'))) ?? '',
      walkthrough: { markdown: walkthroughMd, ...walkthrough },
      files: r.files,
      comments: await loadComments(root, r.id),
      progress: await loadProgress(root, r.id),
      threads: threads.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    };
  },
});

export const progress = defineCommand({
  name: 'progress',
  description: 'Mark walkthrough stops read and files reviewed (only people do this, never the agent)',
  args: z.object({
    ...targetShape,
    read: z.string().optional(),
    unread: z.string().optional(),
    reviewed: z.string().optional(),
    unreviewed: z.string().optional(),
  }),
  options: [
    ...targetOptions,
    { flags: '--read <stop>', description: 'mark a stop read (id path:start-end)' },
    { flags: '--unread <stop>', description: 'mark a stop unread' },
    { flags: '--reviewed <path>', description: 'mark a file reviewed' },
    { flags: '--unreviewed <path>', description: 'mark a file not reviewed' },
  ],
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    return withLock(r.dir, async () => {
      const p = await loadProgress(root, r.id);
      const toggle = (list: string[], add?: string, remove?: string) => {
        const set = new Set(list);
        if (add) set.add(add);
        if (remove) set.delete(remove);
        return [...set];
      };
      const next = progressSchema.parse({
        readStops: toggle(p.readStops, args.read, args.unread),
        reviewedFiles: toggle(p.reviewedFiles, args.reviewed, args.unreviewed),
      });
      await writeJson(join(r.dir, 'progress.json'), next);
      return next;
    });
  },
  format: (p) => `${p.readStops.length} stops read, ${p.reviewedFiles.length} files reviewed`,
});
