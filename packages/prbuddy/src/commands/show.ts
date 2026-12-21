import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { headSha, openRepo } from '@/commands/shared';
import { PrbuddyError } from '@/core/errors';
import { showFile, tryGit } from '@/core/git';
import { targetOptions, targetShape } from '@/core/target';
import { parseRef } from '@/core/walkthrough';

export const show = defineCommand({
  name: 'show',
  description: 'A file at the reviewed commit (never the working tree). Accepts path or path:start-end',
  args: z.object({ ...targetShape, path: z.string().min(1) }),
  positionals: ['<path>'],
  options: targetOptions,
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    const sha = await headSha(repo, args);
    const ref = parseRef(args.path);
    const path = ref?.path ?? args.path;
    const text = await showFile(repo.root, sha, path);
    if (text === null) throw new PrbuddyError('not_found', `${path} doesn't exist at ${sha.slice(0, 7)}`);
    const lines = text.replace(/\n$/, '').split('\n');
    const start = ref?.start ?? 1;
    const end = Math.min(ref?.end ?? lines.length, lines.length);
    return { path, sha, start, text: lines.slice(start - 1, end).join('\n') };
  },
  format: (r) =>
    r.text
      .split('\n')
      .map((l, i) => `${String(r.start + i).padStart(6)}  ${l}`)
      .join('\n'),
});

export const grep = defineCommand({
  name: 'grep',
  description: 'Search the code at the reviewed commit (git grep, extended regex)',
  args: z.object({ ...targetShape, pattern: z.string().min(1) }),
  positionals: ['<pattern>'],
  options: targetOptions,
  async run(args, ctx) {
    const repo = await openRepo(ctx);
    const sha = await headSha(repo, args);
    const out =
      (await tryGit(repo.root, ['grep', '--no-color', '--no-column', '-n', '-I', '-E', '-e', args.pattern, sha])) ?? '';
    const matches = out
      .split('\n')
      .filter(Boolean)
      .slice(0, 300)
      .map((l) => {
        const [, path = '', line = '0', ...rest] = l.split(':');
        return { path, line: Number(line), text: rest.join(':') };
      });
    return { sha, matches };
  },
  format: (r) => r.matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n') || '(no matches)',
});
