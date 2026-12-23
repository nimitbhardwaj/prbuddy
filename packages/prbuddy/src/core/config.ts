import { join } from 'node:path';
import { z } from 'zod';

const configSchema = z.object({
  agent: z.enum(['claude', 'claude-cli', 'acp']).default('claude'),
  acp: z.object({ command: z.string(), args: z.array(z.string()).default([]) }).optional(),
  defaultBase: z.string().optional(),
  bigChange: z
    .object({
      files: z.number().int().positive().default(60),
      lines: z.number().int().positive().default(4000),
      hardStopLines: z.number().int().positive().default(15000),
    })
    .prefault({}),
});

export type Config = z.output<typeof configSchema>;

async function readJson(path: string): Promise<Record<string, unknown>> {
  const file = Bun.file(path);
  if (!(await file.exists())) return {};
  return (await file.json()) as Record<string, unknown>;
}

/**
 * `.prbuddy/config.json` in the repo over `~/.config/prbuddy/config.json`. The agent command (`acp`) comes only
 * from your own config: a branch you check out must not choose what prbuddy runs on your machine.
 */
export async function loadConfig(root: string, home: string): Promise<Config> {
  const user = await readJson(join(home, '.config', 'prbuddy', 'config.json'));
  const repo = await readJson(join(root, '.prbuddy', 'config.json'));
  delete repo.acp;
  return configSchema.parse({ ...user, ...repo });
}
