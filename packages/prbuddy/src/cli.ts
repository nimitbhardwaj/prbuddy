#!/usr/bin/env bun
import { homedir } from 'node:os';
import pkg from '@pkg/package.json';
import { Command as Program } from 'commander';
import { commandList, groups } from '@/commands';
import { type Command, type Context, positionalName, runCommand, type StreamEvent } from '@/commands/define';

const out = (text: string) => process.stdout.write(text);
const err = (text: string) => process.stderr.write(text);

/** `--stream`: NDJSON events with `--json`, else answer text on stdout and progress on stderr. */
function streamPrinter(json: boolean): (event: StreamEvent) => void {
  if (json) return (event) => out(`${JSON.stringify(event)}\n`);
  return (event) => {
    if (event.type === 'text') out(event.text);
    else err(`\x1b[2m· ${event.type === 'tool' ? `${event.name} ${event.detail}` : event.text}\x1b[0m\n`);
  };
}

function addCommand(parent: Program, command: Command, leaf: string): void {
  const sub = parent.command(leaf).description(command.description);
  for (const spec of command.positionals ?? []) sub.argument(spec);
  for (const option of command.options ?? []) sub.option(option.flags, option.description);
  sub.option('--json', 'print JSON');
  if (command.stream) sub.option('--stream', 'print progress as it happens (NDJSON with --json)');

  sub.action(async (...params: unknown[]) => {
    const positionals = command.positionals ?? [];
    const opts = params[positionals.length] as Record<string, unknown>;
    const { json, stream, ...args } = opts;
    positionals.forEach((spec, i) => {
      if (params[i] !== undefined) args[positionalName(spec)] = params[i];
    });
    const ctx: Context = { cwd: process.cwd(), home: process.env.HOME ?? homedir() };
    if (stream) ctx.emit = streamPrinter(Boolean(json));
    const result = await runCommand(command, args, ctx);
    if (stream && !json) return void out('\n');
    out(`${json || !command.format ? JSON.stringify(result, null, 2) : command.format(result)}\n`);
  });
}

const program = new Program('prbuddy')
  .description('AI-guided local code review for pull requests and branches')
  .version(pkg.version)
  .showHelpAfterError();

for (const command of commandList) {
  const words = command.name.split(' ');
  const leaf = words.pop() ?? command.name;
  let parent = program;
  for (const word of words) {
    parent = parent.commands.find((c) => c.name() === word) ?? parent.command(word).description(groups[word] ?? '');
  }
  addCommand(parent, command, leaf);
}

program.parseAsync().catch((error: unknown) => {
  err(`prbuddy: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
