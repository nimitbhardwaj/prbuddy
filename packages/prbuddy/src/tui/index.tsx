/** @jsxImportSource @opentui/react */
import { createCliRenderer } from '@opentui/core';
import { createRoot } from '@opentui/react';
import { commandList } from '@/commands';
import { type Context, runCommand } from '@/commands/define';
import { App } from '@/tui/app';
import type { TuiApi } from '@/tui/ui';

/** prbuddy's commands in process, behind the same names and JSON as the HTTP API. */
export function localApi(ctx: Context): TuiApi {
  const byName = new Map(commandList.map((c) => [c.name, c]));
  const get = (name: string) => {
    const c = byName.get(name);
    if (!c) throw new Error(`no command ${name}`);
    return c;
  };
  return {
    call: (name, args) => runCommand(get(name), args, ctx) as never,
    stream: (name, args, onEvent) => runCommand(get(name), args, { ...ctx, emit: onEvent }) as never,
  };
}

/** Runs the review TUI until the user quits. */
export async function startTui(ctx: Context): Promise<void> {
  // Quitting stops a running agent (else the shell waits for it), but lets a comment that is being saved finish.
  const abort = new AbortController();
  const renderer = await createCliRenderer({ exitOnCtrlC: false });
  await new Promise<void>((resolve) => {
    const quit = () => {
      renderer.destroy();
      abort.abort();
      resolve();
    };
    createRoot(renderer).render(<App api={localApi({ ...ctx, abort })} quit={quit} />);
  });
}
