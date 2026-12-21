import skillText from '@pkg/skill/SKILL.md' with { type: 'text' };
import { agentEnv, getAgent } from '@/agent/adapter';
import type { StreamEvent } from '@/commands/define';
import type { Config } from '@/core/config';
import { loadMeta } from '@/core/store';
import type { TargetArgs } from '@/core/target';

function flagFor(args: TargetArgs): string {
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
  const agent = await getAgent(input.config);
  const started = new Date().toISOString();
  const flag = flagFor(input.args);
  const prompt = `${skillText.replace(/^---[\s\S]*?---\n/, '')}

---

Run these steps now. The target flags to use on every prbuddy command are: \`${flag || '(none: the current branch)'}\`.
The \`prbuddy\` command is on PATH. You may only write files under .prbuddy/reviews/<id>/draft/; other edits are blocked.`;
  input.emit({ type: 'status', text: `generating with ${agent.name}` });
  const result = await agent.run({
    root: input.root,
    mode: 'generate',
    env: await agentEnv(input.root),
    emit: input.emit,
    abort: input.abort,
    prompt,
  });
  const meta = await loadMeta(input.root, input.id).catch(() => null);
  return { id: input.id, saved: meta !== null && meta.createdAt >= started, text: result.text };
}
