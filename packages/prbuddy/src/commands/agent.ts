import { z } from 'zod';
import { ask, checkConsent } from '@/agent/ask';
import { generate as runGenerate } from '@/agent/generate';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview } from '@/commands/shared';
import { reviewId, targetOptions, targetShape } from '@/core/target';

const yes = { flags: '--yes', description: 'agree that code is sent to your agent (asked once per repo)' };

export const askCommand = defineCommand({
  name: 'ask',
  description: 'Ask your agent about the change, with the review and diff as context (read-only)',
  args: z.object({
    ...targetShape,
    question: z.string().min(1),
    thread: z.string().optional(),
    anchor: z.string().optional(),
    yes: z.boolean().default(false),
  }),
  positionals: ['<question>'],
  options: [
    ...targetOptions,
    { flags: '--thread <id>', description: 'continue a thread' },
    { flags: '--anchor <path:line>', description: 'where the reviewer is looking' },
    yes,
  ],
  stream: true,
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    await checkConsent(ctx.home, repo.root, args.yes);
    const review = await openReview(repo.root, args);
    return ask({
      root: repo.root,
      config: repo.config,
      review,
      question: args.question,
      threadId: args.thread,
      anchor: args.anchor,
      emit: ctx.emit ?? (() => {}),
      abort: ctx.abort,
    });
  },
  format: (r) => `${r.answer}\n\n(thread ${r.threadId}: continue with --thread ${r.threadId})`,
});

export const generateCommand = defineCommand({
  name: 'generate',
  description: 'Run the prbuddy skill in your agent to write and save a review',
  args: z.object({ ...targetShape, yes: z.boolean().default(false) }),
  options: [...targetOptions, yes],
  stream: true,
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    await checkConsent(ctx.home, repo.root, args.yes);
    return runGenerate({
      root: repo.root,
      config: repo.config,
      args,
      id: await reviewId(repo.root, args),
      emit: ctx.emit ?? (() => {}),
      abort: ctx.abort,
    });
  },
  format: (r) =>
    r.saved
      ? `prbuddy: review ${r.id} is ready. Open it with: prbuddy web (or prbuddy tui)`
      : `prbuddy: the agent finished without saving a review.\n${r.text}`,
});
