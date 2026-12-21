import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { openRepo, openReview } from '@/commands/shared';
import { postedBody } from '@/core/github';
import { type Comment, loadComments } from '@/core/store';
import { targetOptions, targetShape } from '@/core/target';

function toMarkdown(title: string, comments: Comment[]): string {
  const overall = comments.find((c) => !c.path && !c.replyTo);
  const byFile = new Map<string, Comment[]>();
  for (const c of comments) {
    if (!c.path || c.replyTo) continue;
    byFile.set(c.path, [...(byFile.get(c.path) ?? []), c]);
  }
  const out = [`# Review: ${title}`, ''];
  if (overall) out.push(overall.body, '');
  for (const [path, list] of byFile) {
    out.push(`## ${path}`, '');
    for (const c of list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))) {
      const range = c.endLine ? `${c.line}-${c.endLine}` : `${c.line}`;
      out.push(`- **${c.side === 'old' ? 'old ' : ''}line ${range}**: ${postedBody(c).replaceAll('\n', '\n  ')}`);
      for (const reply of comments.filter((x) => x.replyTo === c.id)) out.push(`  - ${reply.author}: ${reply.body}`);
    }
    out.push('');
  }
  return out.join('\n');
}

export const exportReview = defineCommand({
  name: 'export',
  description: 'Your kept comments as Markdown (or JSON), grouped by file, for the author or their agent',
  args: z.object({ ...targetShape, all: z.boolean().default(false) }),
  options: [...targetOptions, { flags: '--all', description: 'include drafts and GitHub comments' }],
  async run(args, ctx) {
    const { root } = await openRepo(ctx);
    const r = await openReview(root, args);
    const comments = (await loadComments(root, r.id)).filter((c) =>
      args.all ? c.status !== 'dismissed' : c.source !== 'github' && (c.status === 'kept' || c.status === 'pushed'),
    );
    return { markdown: toMarkdown(r.meta.title, comments), comments };
  },
  format: (r) => r.markdown,
});
