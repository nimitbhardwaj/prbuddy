import { z } from 'zod';
import { defineCommand } from '@/commands/define';
import { repoRoot } from '@/core/git';

export const tui = defineCommand({
  name: 'tui',
  description: 'Review in the terminal: the web UI with vim keys (? lists them)',
  args: z.object({}),
  http: false,
  async run(_args, ctx) {
    await repoRoot(ctx.cwd); // fail before taking over the screen
    // Imported here: the TUI imports the command table, which imports this file.
    const { startTui } = await import('@/tui');
    await startTui(ctx);
    return {};
  },
  format: () => '',
});
