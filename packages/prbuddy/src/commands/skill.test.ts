import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import skillText from '@pkg/skill/SKILL.md' with { type: 'text' };
import { runCommand } from '@/commands/define';
import { skillInstall, withAgentsBlock } from '@/commands/skill';
import { makeRepo, tempDir } from '@/testing';

describe('skill install', () => {
  test('installs into the repo, then reports unchanged', async () => {
    const repo = await makeRepo();
    const ctx = { cwd: repo, home: tempDir() };
    const first = await runCommand(skillInstall, {}, ctx);
    expect(first.skill).toEqual({ path: join(repo, '.claude/skills/prbuddy/SKILL.md'), status: 'installed' });
    expect(await Bun.file(first.skill.path).text()).toBe(skillText);
    expect((await runCommand(skillInstall, {}, ctx)).skill.status).toBe('unchanged');
  });

  test('updates an outdated copy', async () => {
    const repo = await makeRepo();
    const path = join(repo, '.claude/skills/prbuddy/SKILL.md');
    await Bun.write(path, 'old');
    const result = await runCommand(skillInstall, {}, { cwd: repo, home: tempDir() });
    expect(result.skill.status).toBe('updated');
  });

  test('--global installs to home and works outside a repo', async () => {
    const home = tempDir();
    const result = await runCommand(skillInstall, { global: true }, { cwd: tempDir(), home });
    expect(result.skill.path).toBe(join(home, '.claude/skills/prbuddy/SKILL.md'));
  });

  test('outside a repo without --global fails clearly', async () => {
    expect(runCommand(skillInstall, {}, { cwd: tempDir(), home: tempDir() })).rejects.toThrow(
      'not inside a git repository',
    );
  });

  test('rejects unknown types of args', async () => {
    expect(runCommand(skillInstall, { global: 'yes' }, { cwd: tempDir(), home: tempDir() })).rejects.toThrow();
  });

  test('--agents-md adds one block and keeps the rest', async () => {
    const repo = await makeRepo();
    await Bun.write(join(repo, 'AGENTS.md'), '# Our agent rules\n\nBe nice.\n');
    const ctx = { cwd: repo, home: tempDir() };
    const result = await runCommand(skillInstall, { agentsMd: true }, ctx);
    expect(result.agentsMd?.status).toBe('updated');
    await runCommand(skillInstall, { agentsMd: true }, ctx);
    const text = await Bun.file(join(repo, 'AGENTS.md')).text();
    expect(text.startsWith('# Our agent rules\n\nBe nice.\n\n<!-- prbuddy:start -->')).toBe(true);
    expect(text.split('<!-- prbuddy:start -->').length).toBe(2);
  });
});

describe('withAgentsBlock', () => {
  test('replaces an existing block in place', () => {
    const out = withAgentsBlock('a\n<!-- prbuddy:start -->\nold\n<!-- prbuddy:end -->\nb\n');
    expect(out.startsWith('a\n<!-- prbuddy:start -->\n## Code review with prbuddy')).toBe(true);
    expect(out.endsWith('<!-- prbuddy:end -->\nb\n')).toBe(true);
    expect(out).not.toContain('old');
  });

  test('empty file gets just the block', () => {
    expect(withAgentsBlock('').startsWith('<!-- prbuddy:start -->')).toBe(true);
  });
});

test('SKILL.md starts with frontmatter Claude Code can read', () => {
  expect(skillText).toMatch(/^---\nname: prbuddy\ndescription: .+\n(?:.+\n)*?---\n/);
});
