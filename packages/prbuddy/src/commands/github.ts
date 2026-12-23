import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview, type StoredReview } from '@/commands/shared';
import { currentHead } from '@/commands/status';
import { PrbuddyError } from '@/core/errors';
import { apiArgs, gh, repoFromPrUrl } from '@/core/gh';
import { buildReview, githubLogin, mergeGithubComments, pullGithubComments } from '@/core/github';
import { type Comment, loadComments, saveComments, withLock } from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';

function prOf(r: StoredReview) {
  if (!r.meta.pr) throw new PrbuddyError('bad_request', `${r.id} is not a pull request review`);
  return r.meta.pr;
}

export const ghPull = defineCommand({
  name: 'gh pull',
  description: "Fetch the PR's review comments from GitHub",
  args: z.object(targetShape),
  options: targetOptions,
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const { url } = prOf(r);
    const [pulled, me] = await Promise.all([pullGithubComments(root, url), githubLogin(root, url)]);
    return withLock(r.dir, async () => {
      const { comments, added } = mergeGithubComments(await loadComments(root, r.id), pulled, me);
      await saveComments(root, r.id, comments);
      return { added, total: pulled.length };
    });
  },
  format: (r) => `prbuddy: ${r.added} new GitHub comments (${r.total} on the PR)`,
});

export const ghPush = defineCommand({
  name: 'gh push',
  description: 'Post kept comments as one pending GitHub review (--submit posts it as Comment). Never approves',
  args: z.object({
    ...targetShape,
    submit: z.boolean().default(false),
    dryRun: z.boolean().default(false),
    force: z.boolean().default(false),
  }),
  options: [
    ...targetOptions,
    { flags: '--submit', description: 'submit the review as Comment instead of leaving it pending' },
    { flags: '--dry-run', description: 'show what would be posted, post nothing' },
    { flags: '--force', description: 'push even though the PR has new commits since the review' },
  ],
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const pr = prOf(r);
    const comments = await loadComments(root, r.id);
    const { payload, included, outdated } = buildReview(comments, r.meta.headSha, args.submit);
    const replies = comments.filter(
      (c) => c.status === 'kept' && c.source !== 'github' && c.replyTo?.startsWith('gh-'),
    );
    const preview = {
      review: payload,
      replies: replies.map((c) => ({ replyTo: c.replyTo, body: c.body })),
      outdated: outdated.map((c) => ({ id: c.id, path: c.path, line: c.line, body: c.body })),
    };
    if (args.dryRun) return { posted: false, ...preview };
    if (included.length === 0 && replies.length === 0)
      throw new PrbuddyError('bad_request', 'nothing to push: keep some comments first');
    const head = await currentHead(root, r.meta);
    if (head && head !== r.meta.headSha && !args.force) {
      throw new PrbuddyError(
        'conflict',
        'the PR has new commits since this review; regenerate it, or pass --force (comments may land on the wrong lines)',
      );
    }
    const ref = repoFromPrUrl(pr.url);
    // Each post is marked as soon as it lands, so a retry after a failure doesn't post it twice.
    const markPushed = (posted: Comment[]) =>
      withLock(r.dir, async () => {
        const ids = new Set(posted.map((c) => c.id));
        const fresh = await loadComments(root, r.id);
        for (const c of fresh) if (ids.has(c.id)) c.status = 'pushed';
        await saveComments(root, r.id, fresh);
      });
    if (included.length > 0) {
      await gh(
        root,
        [...apiArgs(ref, `pulls/${pr.number}/reviews`), '--method', 'POST', '--input', '-'],
        JSON.stringify(payload),
      );
      await markPushed(included);
    }
    // GitHub's review API can't hold replies; they are posted one by one, right away.
    for (const c of replies) {
      const id = c.replyTo?.slice(3);
      await gh(root, [
        ...apiArgs(ref, `pulls/${pr.number}/comments/${id}/replies`),
        '--method',
        'POST',
        '-f',
        `body=${c.body}`,
      ]);
      await markPushed([c]);
    }
    return { posted: true, ...preview };
  },
  format: (r) =>
    r.posted
      ? `prbuddy: posted ${r.review.comments.length} comments${r.review.event ? ' as a review' : ' as a pending review: submit it on GitHub'}${r.replies.length ? ` and ${r.replies.length} replies` : ''}`
      : JSON.stringify(r, null, 2),
});
