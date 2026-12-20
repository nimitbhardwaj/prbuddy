import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import skillText from '@pkg/skill/SKILL.md' with { type: 'text' };
import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { repoRoot } from '@/core/git';

type WriteStatus = 'installed' | 'updated' | 'unchanged';

const AGENTS_START = '<!-- prbuddy:start -->';
const AGENTS_END = '<!-- prbuddy:end -->';
const AGENTS_BLOCK = `${AGENTS_START}
## Code review with prbuddy

When asked to review a pull request or branch with prbuddy, run \`prbuddy skill show\` and follow the steps it prints.
${AGENTS_END}`;

async function writeIfChanged(path: string, text: string): Promise<WriteStatus> {
  const file = Bun.file(path);
  const existed = await file.exists();
  if (existed && (await file.text()) === text) return 'unchanged';
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, text);
  return existed ? 'updated' : 'installed';
}

/** Puts prbuddy's block into AGENTS.md: replaces an existing block, else appends one. */
export function withAgentsBlock(current: string): string {
  const start = current.indexOf(AGENTS_START);
  const end = current.indexOf(AGENTS_END);
  if (start !== -1 && end > start) {
    return current.slice(0, start) + AGENTS_BLOCK + current.slice(end + AGENTS_END.length);
  }
  if (current.trim() === '') return `${AGENTS_BLOCK}\n`;
  return `${current.trimEnd()}\n\n${AGENTS_BLOCK}\n`;
}

export const skillInstall = defineCommand({
  name: 'skill install',
  description: 'Install the prbuddy skill for Claude Code (this repo, or --global)',
  args: z.object({
    global: z.boolean().default(false),
    agentsMd: z.boolean().default(false),
  }),
  options: [
    { flags: '--global', description: 'install to ~/.claude/skills instead of this repo' },
    { flags: '--agents-md', description: "also add prbuddy's steps to this repo's AGENTS.md, for other agents" },
  ],
  async run(args, ctx) {
    const root = args.global && !args.agentsMd ? null : await repoRoot(ctx.cwd);
    const skillPath = join(args.global || !root ? ctx.home : root, '.claude', 'skills', 'prbuddy', 'SKILL.md');
    const skill = { path: skillPath, status: await writeIfChanged(skillPath, skillText) };
    if (!args.agentsMd || !root) return { skill };

    const agentsPath = join(root, 'AGENTS.md');
    const file = Bun.file(agentsPath);
    const current = (await file.exists()) ? await file.text() : '';
    return {
      skill,
      agentsMd: { path: agentsPath, status: await writeIfChanged(agentsPath, withAgentsBlock(current)) },
    };
  },
  format(result) {
    const lines = [`prbuddy: skill ${result.skill.status}: ${result.skill.path}`];
    if (result.agentsMd) lines.push(`prbuddy: AGENTS.md ${result.agentsMd.status}: ${result.agentsMd.path}`);
    if (result.skill.status !== 'unchanged')
      lines.push('In Claude Code, run: /prbuddy pr <number>  (or /prbuddy for this branch)');
    return lines.join('\n');
  },
});

export const skillShow = defineCommand({
  name: 'skill show',
  description: "Print the prbuddy skill (the review steps), for agents that don't load skills",
  args: z.object({}),
  async run() {
    return { text: skillText };
  },
  format: (result) => result.text,
});
