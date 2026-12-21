import type { z } from 'zod';
import { askCommand, generateCommand } from '@/commands/agent';
import {
  commentAdd,
  commentDismiss,
  commentEdit,
  commentKeep,
  commentReply,
  commentRm,
  commentsList,
} from '@/commands/comment';
import type { Command } from '@/commands/define';
import { diff } from '@/commands/diff';
import { exportReview } from '@/commands/export';
import { ghPull, ghPush } from '@/commands/github';
import { list } from '@/commands/list';
import { progress, review } from '@/commands/review';
import { save } from '@/commands/save';
import { grep, show } from '@/commands/show';
import { skillInstall, skillShow } from '@/commands/skill';
import { status } from '@/commands/status';
import { tui } from '@/commands/tui';
import { web } from '@/commands/web';

/** The command table. Both the CLI (cli.ts) and the HTTP API (server.ts) are built from it. */
const commands = [
  list,
  diff,
  show,
  grep,
  save,
  status,
  review,
  progress,
  commentAdd,
  commentEdit,
  commentReply,
  commentKeep,
  commentDismiss,
  commentRm,
  commentsList,
  ghPull,
  ghPush,
  exportReview,
  askCommand,
  generateCommand,
  skillInstall,
  skillShow,
  web,
  tui,
] as const;

/** Descriptions for command groups (the first word of multi-word names). */
export const groups: Record<string, string> = {
  skill: 'Manage the prbuddy skill for your coding agent',
  comment: 'Add, edit, keep, dismiss, reply to or delete review comments',
  gh: 'Sync comments with the GitHub pull request',
};

type HttpCommands = Exclude<(typeof commands)[number], { name: 'web' | 'tui' }>;

/** Typed map of the HTTP API, for the web app: `Api['comment add']['args' | 'result']`. */
export type Api = {
  [C in HttpCommands as C['name']]: C extends Command<infer S, infer R> ? { args: z.input<S>; result: R } : never;
};

export const commandList: readonly Command[] = commands as readonly Command[];
