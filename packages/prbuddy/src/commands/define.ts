import { z } from 'zod';
import { PrbuddyError } from '@/core/errors';

/** Events a streaming command (ask, generate) emits while it runs. */
export type StreamEvent =
  { type: 'text'; text: string } | { type: 'tool'; name: string; detail: string } | { type: 'status'; text: string };

/** What every command gets besides its args. The server fixes cwd to where `prbuddy web` started. */
export interface Context {
  cwd: string;
  home: string;
  /** Set when the caller wants progress events (CLI `--stream`, or SSE from the server). */
  emit?: (event: StreamEvent) => void;
  /** Stops the agent ask or generate runs. */
  abort?: AbortController;
}

export interface CliOption {
  /** commander flags, e.g. '--global' or '--port <n>'. The camelCased name must match a key of `args`. */
  flags: string;
  description: string;
}

export interface Command<S extends z.ZodType = z.ZodType, R = unknown> {
  /** Space-separated for subcommands: 'skill install' → `prbuddy skill install`, `POST /api/skill/install`. */
  name: string;
  description: string;
  args: S;
  /** Positional CLI arguments, commander syntax: '<path>' (required) or '[question]'. The name is the args key. */
  positionals?: string[];
  options?: CliOption[];
  /** false = CLI only (e.g. `web` itself). */
  http?: boolean;
  /** Emits StreamEvents through ctx.emit: CLI gets `--stream`, the server answers with SSE. */
  stream?: boolean;
  run(args: z.output<S>, ctx: Context): Promise<R>;
  /** Text for people when `--json` isn't given. Defaults to pretty JSON. */
  format?(result: R): string;
}

/** Keeps the literal name, so the web app gets a typed API map (`Api['comment add']`). */
export function defineCommand<const N extends string, S extends z.ZodType, R>(
  command: Command<S, R> & { name: N },
): Command<S, R> & { name: N } {
  return command;
}

/** The single path both doors use: validate raw input, then run. */
export async function runCommand<S extends z.ZodType, R>(
  command: Command<S, R>,
  raw: unknown,
  ctx: Context,
): Promise<R> {
  const parsed = command.args.safeParse(raw ?? {});
  if (!parsed.success) throw new PrbuddyError('bad_request', z.prettifyError(parsed.error));
  return command.run(parsed.data, ctx);
}

export function httpPath(command: Pick<Command, 'name'>): string {
  return `/api/${command.name.replaceAll(' ', '/')}`;
}

export const positionalName = (spec: string) => spec.replace(/[<>[\].]/g, '');
