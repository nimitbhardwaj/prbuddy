import { expect, test } from 'bun:test';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { commandList } from '@/commands';
import { httpPath, runCommand } from '@/commands/define';
import { save } from '@/commands/save';
import { createApp } from '@/server';
import { goodDraft, makeFixture, tempDir, writeFiles } from '@/testing';

/**
 * Every HTTP command must give the same JSON (or the same error) through `prbuddy <cmd> --json` and
 * `POST /api/<cmd>`. Each case runs on two fresh fixture repos, one per door; paths, dates and ids are normalized.
 */
type Setup = 'fixture' | 'draft' | 'saved';
interface Case {
  name: string;
  cli: string[];
  body: Record<string, unknown>;
  setup?: Setup;
}

const B = { branch: 'feat/x', base: 'main' };
const BF = ['--branch', 'feat/x', '--base', 'main'];

const cases: Case[] = [
  { name: 'list', cli: [], body: {} },
  { name: 'diff', cli: BF, body: B },
  { name: 'show', cli: ['src/b.ts:1-2', ...BF], body: { ...B, path: 'src/b.ts:1-2' } },
  { name: 'grep', cli: ['return', ...BF], body: { ...B, pattern: 'return' } },
  { name: 'save', cli: BF, body: B, setup: 'draft' },
  { name: 'save', cli: BF, body: B }, // no draft: same error both ways
  { name: 'status', cli: [], body: {}, setup: 'saved' },
  { name: 'review', cli: [], body: {}, setup: 'saved' },
  { name: 'progress', cli: ['--read', 'src/b.ts:1-3'], body: { read: 'src/b.ts:1-3' }, setup: 'saved' },
  {
    name: 'comment add',
    cli: ['Nice', '--path', 'src/b.ts', '--line', '2'],
    body: { body: 'Nice', path: 'src/b.ts', line: 2 },
    setup: 'saved',
  },
  {
    name: 'comment add',
    cli: ['Off', '--path', 'src/b.ts', '--line', '99'],
    body: { body: 'Off', path: 'src/b.ts', line: 99 },
    setup: 'saved',
  },
  { name: 'comment edit', cli: ['nope', 'x'], body: { id: 'nope', body: 'x' }, setup: 'saved' },
  { name: 'comment reply', cli: ['nope', 'x'], body: { id: 'nope', body: 'x' }, setup: 'saved' },
  { name: 'comment keep', cli: ['nope'], body: { id: 'nope' }, setup: 'saved' },
  { name: 'comment dismiss', cli: ['nope'], body: { id: 'nope' }, setup: 'saved' },
  { name: 'comment rm', cli: ['nope'], body: { id: 'nope' }, setup: 'saved' },
  { name: 'comments', cli: ['--all'], body: { all: true }, setup: 'saved' },
  { name: 'gh pull', cli: [], body: {}, setup: 'saved' },
  { name: 'gh push', cli: ['--dry-run'], body: { dryRun: true }, setup: 'saved' },
  { name: 'export', cli: [], body: {}, setup: 'saved' },
  { name: 'ask', cli: ['What is b?'], body: { question: 'What is b?' }, setup: 'saved' },
  { name: 'generate', cli: [], body: {} },
  { name: 'skill install', cli: [], body: {} },
  { name: 'skill install', cli: ['--agents-md'], body: { agentsMd: true } },
  { name: 'skill install', cli: ['--global'], body: { global: true } },
  { name: 'skill show', cli: [], body: {} },
];

const CLI = join(import.meta.dir, '..', 'cli.ts');
const HOST = '127.0.0.1:1';

// A `gh` that always fails the same way, so nothing depends on this machine's GitHub login.
const fakeGh = join(tempDir(), 'gh');
await Bun.write(fakeGh, '#!/bin/sh\necho "no GitHub here" >&2\nexit 1\n');
chmodSync(fakeGh, 0o755);
process.env.PRBUDDY_GH = fakeGh;

async function prepare(setup: Setup): Promise<{ repo: string; home: string }> {
  const repo = await makeFixture();
  const home = tempDir();
  if (setup !== 'fixture') await writeFiles(repo, goodDraft);
  if (setup === 'saved') await runCommand(save, B, { cwd: repo, home });
  return { repo, home };
}

function normalize(value: unknown, repo: string, home: string): unknown {
  const text = JSON.stringify(value)
    .replaceAll(repo, '<repo>')
    .replaceAll(home, '<home>')
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<date>')
    .replace(/"id":"[0-9a-f]{8}"/g, '"id":"<id>"');
  return JSON.parse(text);
}

async function viaCli(c: Case): Promise<unknown> {
  const { repo, home } = await prepare(c.setup ?? 'fixture');
  const proc = Bun.spawn(['bun', CLI, ...c.name.split(' '), ...c.cli, '--json'], {
    cwd: repo,
    env: { ...process.env, HOME: home },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const result = code === 0 ? JSON.parse(out) : { error: err.trim().replace(/^prbuddy: /, '') };
  return normalize(result, repo, home);
}

async function viaHttp(c: Case): Promise<unknown> {
  const { repo, home } = await prepare(c.setup ?? 'fixture');
  const app = createApp({ ctx: { cwd: repo, home }, token: 't', hosts: [HOST] });
  const res = await app.fetch(
    new Request(`http://${HOST}${httpPath(c)}`, {
      method: 'POST',
      headers: { host: HOST, authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify(c.body),
    }),
  );
  const json = (await res.json()) as { error?: { message: string } };
  return normalize(res.ok ? json : { error: json.error?.message }, repo, home);
}

test('every HTTP command has a parity case', () => {
  const http = commandList.filter((c) => c.http !== false).map((c) => c.name);
  expect(new Set(cases.map((c) => c.name))).toEqual(new Set(http));
});

for (const c of cases) {
  test(`parity: ${c.name} ${c.cli.join(' ')}`, async () => {
    const [cli, http] = await Promise.all([viaCli(c), viaHttp(c)]);
    expect(cli).toEqual(http);
  });
}
