import skillText from '@pkg/skill/SKILL.md' with { type: 'text' };
import { getAgent, withAgentEnv } from '@/agent/adapter';
import type { StreamEvent } from '@/commands/define';
import type { Config } from '@/core/config';
import { PrbuddyError } from '@/core/errors';
import { loadMeta } from '@/core/store';
import type { TargetArgs } from '@/core/target';

export function flagFor(args: TargetArgs): string {
  if (args.review) {
    const pr = /^pr-(\d+)$/.exec(args.review)?.[1];
    if (pr) return `--pr ${pr}`;
    throw new PrbuddyError('bad_request', 'pass --branch <name> for a branch review (its name is not in the id)');
  }
  if (args.pr) return `--pr ${args.pr}`;
  if (args.branch) return `--branch '${args.branch.replaceAll("'", '')}'${args.base ? ` --base '${args.base}'` : ''}`;
  return args.base ? `--base '${args.base}'` : '';
}

/** Runs the prbuddy skill in the user's agent (spec 7.3). Drafts may only be written under .prbuddy/reviews/<id>/draft/. */
export async function generate(input: {
  root: string;
  config: Config;
  args: TargetArgs;
  id: string;
  emit: (e: StreamEvent) => void;
  abort?: AbortController;
}): Promise<{ id: string; saved: boolean; text: string }> {
  const flag = flagFor(input.args);
  const agent = await getAgent(input.config);
  const started = new Date().toISOString();
  const prompt = `${skillText.replace(/^---[\s\S]*?---\n/, '')}

---

Run these steps now. The target flags to use on every prbuddy command are: \`${flag || '(none: the current branch)'}\`.
The \`prbuddy\` command is on PATH, and you are already in the repo.
In the shell, only \`prbuddy diff|show|grep|save\` may run, one plain command per call: no \`cd\`, pipes, redirects, \`;\` or \`&&\`, and no other programs (\`jq\`, \`cat\`, \`head\`, \`prbuddy --help\`). Put regexes and globs in single quotes.
If the diff output is too long to show, read the saved output with your file-reading tool in small ranges, or run \`prbuddy diff\` again with \`--path '<glob>'\` for one area at a time.
You may only write files under .prbuddy/reviews/<id>/draft/, with your file-writing tool; other edits are blocked.`;
  input.emit({ type: 'status', text: `generating with ${agent.name}` });
  const { root, emit, abort } = input;
  const result = await withAgentEnv(undefined, (env) =>
    agent.run({ root, mode: 'generate', env, emit, abort, prompt }),
  );
  const meta = await loadMeta(input.root, input.id).catch(() => null);
  return { id: input.id, saved: meta !== null && meta.createdAt >= started, text: result.text };
}
