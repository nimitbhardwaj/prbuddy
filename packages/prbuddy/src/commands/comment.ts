import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview, type StoredReview } from '@/commands/shared';
import { PrbuddyError } from '@/core/errors';
import { type Comment, loadComments, newId, saveComments, sideSchema, withLock } from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';
import { checkCommentRange } from '@/core/walkthrough';

/** Loads comments under the review's lock, lets `fn` change them, saves, and returns what `fn` returns. */
async function editComments<T>(
  args: z.output<z.ZodObject<typeof targetShape>>,
  cwd: { cwd: string; home: string },
  fn: (comments: Comment[], review: StoredReview) => T,
) {
  const { root } = await openRepo(cwd);
  const r = await openReview(root, args);
  return withLock(r.dir, async () => {
    const comments = await loadComments(root, r.id);
    const result = fn(comments, r);
    await saveComments(root, r.id, comments);
    return result;
  });
}

function find(comments: Comment[], id: string): Comment {
  const c = comments.find((x) => x.id === id);
  if (!c) throw new PrbuddyError('not_found', `no comment ${id}`);
  return c;
}

/** What's on GitHub is changed on GitHub: an edit here would never get there. */
function refuseOnGithub(c: Comment): void {
  if (c.source === 'github' || c.status === 'pushed')
    throw new PrbuddyError('bad_request', `comment ${c.id} is already on GitHub`);
}

const idArgs = z.object({ ...targetShape, id: z.string().min(1) });

export const commentAdd = defineCommand({
  name: 'comment add',
  description: 'Add a comment on changed lines, or the overall comment (no --path)',
  args: z.object({
    ...targetShape,
    body: z.string().min(1),
    path: z.string().optional(),
    line: z.coerce.number().int().positive().optional(),
    endLine: z.coerce.number().int().positive().optional(),
    side: sideSchema.default('new'),
  }),
  positionals: ['<body>'],
  options: [
    ...targetOptions,
    { flags: '--path <path>', description: 'file (omit for the overall comment)' },
    { flags: '--line <n>', description: 'line (new-file number; old-file with --side old)' },
    { flags: '--end-line <n>', description: 'last line of a range' },
    { flags: '--side <side>', description: 'new (default) or old' },
  ],
  run: (args, ctx) =>
    editComments(args, ctx, (comments, r) => {
      const now = new Date().toISOString();
      if (!args.path) {
        // One overall comment per review: adding again replaces its text.
        const overall = comments.find((c) => !c.path && c.author === 'me' && c.status !== 'pushed');
        if (overall) {
          overall.body = args.body;
          return overall;
        }
        const c: Comment = {
          id: newId(),
          body: args.body,
          author: 'me',
          source: 'local',
          status: 'kept',
          createdAt: now,
        };
        comments.push(c);
        return c;
      }
      if (!args.line) throw new PrbuddyError('bad_request', '--line is required with --path');
      const reason = checkCommentRange(
        r.files.find((f) => f.path === args.path),
        args.path,
        args.side,
        args.line,
        args.endLine,
      );
      if (reason) throw new PrbuddyError('bad_request', reason);
      const c: Comment = {
        id: newId(),
        path: args.path,
        line: args.line,
        ...(args.endLine && args.endLine !== args.line ? { endLine: args.endLine } : {}),
        side: args.side,
        body: args.body,
        author: 'me',
        source: 'local',
        status: 'kept',
        createdAt: now,
      };
      comments.push(c);
      return c;
    }),
  format: (c) => `prbuddy: comment ${c.id} saved`,
});

export const commentReply = defineCommand({
  name: 'comment reply',
  description: 'Reply to a comment (yours, a suggestion, or one from GitHub)',
  args: z.object({ ...targetShape, id: z.string().min(1), body: z.string().min(1) }),
  positionals: ['<id>', '<body>'],
  options: targetOptions,
  run: (args, ctx) =>
    editComments(args, ctx, (comments) => {
      const parent = find(comments, args.id);
      const c: Comment = {
        id: newId(),
        ...(parent.path ? { path: parent.path, line: parent.line, side: parent.side } : {}),
        body: args.body,
        replyTo: parent.id,
        author: 'me',
        source: 'local',
        status: 'kept',
        createdAt: new Date().toISOString(),
      };
      comments.push(c);
      return c;
    }),
  format: (c) => `prbuddy: reply ${c.id} saved`,
});

export const commentEdit = defineCommand({
  name: 'comment edit',
  description: 'Change the text of a comment or suggestion (a suggestion you edit is kept)',
  args: z.object({ ...targetShape, id: z.string().min(1), body: z.string().min(1) }),
  positionals: ['<id>', '<body>'],
  options: targetOptions,
  run: (args, ctx) =>
    editComments(args, ctx, (comments) => {
      const c = find(comments, args.id);
      refuseOnGithub(c);
      c.body = args.body;
      if (c.status === 'draft') c.status = 'kept';
      return c;
    }),
  format: (c) => `prbuddy: comment ${c.id} updated`,
});

function setStatus<const N extends string>(name: N, description: string, status: 'kept' | 'dismissed') {
  return defineCommand({
    name,
    description,
    args: idArgs,
    positionals: ['<id>'],
    options: targetOptions,
    run: (args, ctx) =>
      editComments(args, ctx, (comments) => {
        const c = find(comments, args.id);
        refuseOnGithub(c);
        c.status = status;
        return c;
      }),
    format: (c) => `prbuddy: comment ${c.id} ${status}`,
  });
}

export const commentKeep = setStatus(
  'comment keep',
  'Keep a suggested comment (it will be pushed or exported)',
  'kept',
);
export const commentDismiss = setStatus('comment dismiss', 'Dismiss a suggested comment', 'dismissed');

export const commentRm = defineCommand({
  name: 'comment rm',
  description: 'Delete one of your comments (and its replies)',
  args: idArgs,
  positionals: ['<id>'],
  options: targetOptions,
  run: (args, ctx) =>
    editComments(args, ctx, (comments) => {
      const c = find(comments, args.id);
      if (c.source !== 'local' || c.status === 'pushed')
        throw new PrbuddyError('bad_request', 'only your own unpushed comments can be deleted');
      const gone = new Set([c.id, ...comments.filter((x) => x.replyTo === c.id).map((x) => x.id)]);
      const rest = comments.filter((x) => !gone.has(x.id));
      comments.splice(0, comments.length, ...rest);
      return { removed: [...gone] };
    }),
  format: (r) => `prbuddy: removed ${r.removed.length} comment(s)`,
});

export const commentsList = defineCommand({
  name: 'comments',
  description: 'List comments (kept, yours and GitHub; --all adds drafts and dismissed)',
  args: z.object({ ...targetShape, all: z.boolean().default(false) }),
  options: [...targetOptions, { flags: '--all', description: 'include drafts and dismissed suggestions' }],
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const comments = await loadComments(root, r.id);
    return { comments: args.all ? comments : comments.filter((c) => c.status !== 'draft' && c.status !== 'dismissed') };
  },
  format: (r) =>
    r.comments
      .map(
        (c) =>
          `${c.id}  ${c.path ? `${c.path}:${c.line}` : '(overall)'}  [${c.status}] ${c.author}: ${c.body.split('\n')[0]}`,
      )
      .join('\n') || '(no comments)',
});
