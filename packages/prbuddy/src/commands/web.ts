import { z } from 'zod';
import { defineCommand } from '@/commands/define';

export const web = defineCommand({
  name: 'web',
  description: 'Start the local review UI (127.0.0.1 only)',
  args: z.object({
    port: z.coerce.number().int().min(0).max(65535).default(0),
    open: z.boolean().default(true),
  }),
  options: [
    { flags: '--port <n>', description: 'port to listen on (default: a free one)' },
    { flags: '--no-open', description: "don't open the browser" },
  ],
  http: false,
  async run(args, ctx) {
    // Imported here, not at the top: the server imports the command table, which imports this file.
    const { startServer } = await import('@/server');
    const { url } = await startServer({ ctx, port: args.port });
    if (args.open)
      Bun.spawn([process.platform === 'darwin' ? 'open' : 'xdg-open', url], { stdout: 'ignore', stderr: 'ignore' });
    return { url };
  },
  format: (result) => `prbuddy: review UI at ${result.url}\nPress Ctrl+C to stop.`,
});
