import { chmod, mkdir } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import type { StreamEvent } from '@/commands/define';
import type { Config } from '@/core/config';
import { PrbuddyError } from '@/core/errors';
import { prbuddyDir } from '@/core/store';
import { REVIEW_ID } from '@/core/target';

export type Mode = 'ask' | 'generate';

export interface AgentRun {
  root: string;
  mode: Mode;
  prompt: string;
  /** Resume this session (adapters that can't resume ignore it; the caller replays history instead). */
  sessionId?: string;
  env: Record<string, string>;
  emit: (event: StreamEvent) => void;
  /** Stops the agent. */
  abort?: AbortController;
}

interface AgentResult {
  sessionId?: string;
  text: string;
}

export interface Agent {
  name: string;
  canResume: boolean;
  run(run: AgentRun): Promise<AgentResult>;
}

export type Decision = { allow: true } | { allow: false; reason: string };

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
const SHELL_META = /[;&|`$<>(){}\n\\]/;

/** May the agent run this shell command? Only prbuddy's read commands (and save, while generating). */
export function allowCommand(mode: Mode, command: string): Decision {
  const cmd = command.trim();
  // '…' is literal to the shell, so a quoted regex may hold `|` or `$`. A `"` could turn a `'` into plain text, so
  // then the whole command is checked; a newline is refused anywhere (after a `#` it would start a new command).
  const bare = cmd.replace(/'[^']*'/g, '');
  const unsafe = bare.includes('"') ? SHELL_META.test(cmd) : SHELL_META.test(bare) || bare.includes("'");
  if (cmd.includes('\n') || unsafe)
    return { allow: false, reason: 'only a single prbuddy command is allowed (no pipes, chaining or substitution)' };
  const allowed =
    mode === 'generate' ? /^prbuddy (show|diff|grep|save|skill show)(\s|$)/ : /^prbuddy (show|diff|grep)(\s|$)/;
  if (allowed.test(cmd)) return { allow: true };
  return { allow: false, reason: `only \`prbuddy show|diff|grep${mode === 'generate' ? '|save' : ''}\` may run here` };
}

/** May the agent read here? Only inside the repo: you agreed to send this repo's code, not the rest of your disk. */
export function allowRead(root: string, path: string): Decision {
  const full = resolve(root, path);
  if (!path.startsWith('~') && (full === root || full.startsWith(root + sep))) return { allow: true };
  return { allow: false, reason: `read only inside the repo (${root})` };
}

/** May the agent write this file? Only in a review's draft folder (.prbuddy/reviews/<id>/draft/), and only while generating. */
export function allowWrite(mode: Mode, root: string, path: string): Decision {
  if (mode !== 'generate') return { allow: false, reason: 'Ask is read-only' };
  const reviews = join(prbuddyDir(root), 'reviews') + sep;
  const full = resolve(root, path);
  const [id, folder, ...rest] = full.startsWith(reviews) ? full.slice(reviews.length).split(sep) : [];
  if (id && REVIEW_ID.test(id) && folder === 'draft' && rest.length > 0) return { allow: true };
  return { allow: false, reason: `write only under ${reviews}<review id>/draft/` };
}

/**
 * The permission policy, enforced by prbuddy rather than by the prompt (spec 7.2): read inside the repo,
 * run prbuddy's read commands, write drafts while generating. Everything else is denied.
 */
export function decide(mode: Mode, root: string, tool: string, input: Record<string, unknown>): Decision {
  if (tool === 'TodoWrite') return { allow: true };
  if (READ_TOOLS.has(tool)) {
    // Glob's pattern can be a path of its own (`/etc/**`, `../**`).
    const paths = [input.file_path ?? input.notebook_path ?? input.path ?? '', tool === 'Glob' ? input.pattern : ''];
    return paths.map((p) => allowRead(root, String(p ?? ''))).find((d) => !d.allow) ?? { allow: true };
  }
  if (tool === 'Bash') return allowCommand(mode, String(input.command ?? ''));
  if (WRITE_TOOLS.has(tool)) return allowWrite(mode, root, String(input.file_path ?? input.notebook_path ?? ''));
  return { allow: false, reason: `${tool} is not available in prbuddy ${mode}` };
}

/** The command that runs this very prbuddy: the compiled binary, or `bun cli.ts` in development. */
function selfCommand(): string[] {
  const exe = process.execPath;
  return basename(exe).startsWith('bun') ? [exe, Bun.main] : [exe];
}

/**
 * Puts a `prbuddy` shim first on PATH, so the agent runs this same prbuddy. `head` pins `prbuddy show|grep` to
 * that commit (Ask: the saved review's), even when the branch has moved on since.
 */
export async function agentEnv(root: string, head?: string): Promise<Record<string, string>> {
  const bin = join(prbuddyDir(root), 'bin');
  await mkdir(bin, { recursive: true });
  const shim = join(bin, 'prbuddy');
  const quoted = selfCommand().map((p) => `'${p.replaceAll("'", `'\\''`)}'`);
  await Bun.write(shim, `#!/bin/sh\nexec ${quoted.join(' ')} "$@"\n`);
  await chmod(shim, 0o755);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.PATH = `${bin}:${process.env.PATH ?? ''}`;
  delete env.PRBUDDY_HEAD;
  if (head) env.PRBUDDY_HEAD = head;
  return env;
}

export async function getAgent(config: Config): Promise<Agent> {
  if (config.agent === 'acp') {
    if (!config.acp) throw new PrbuddyError('bad_request', 'agent "acp" needs `acp.command` in .prbuddy/config.json');
    const { acpAgent } = await import('@/agent/acp');
    return acpAgent(config.acp);
  }
  if (config.agent === 'claude-cli') return (await import('@/agent/claude-cli')).claudeCliAgent;
  return (await import('@/agent/claude')).claudeAgent;
}
