/** @jsxImportSource @opentui/react */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { testRender } from '@opentui/react/test-utils';
import { runCommand } from '@/commands/define';
import { save } from '@/commands/save';
import { goodDraft, makeFixture, tempDir, writeFiles } from '@/testing';
import { App } from '@/tui/app';
import { localApi } from '@/tui/index';
import { createKeySequencer } from '@/tui/keys';
import { markdownRows, wrap } from '@/tui/rows';
import { dark } from '@/tui/theme';

// The renderer drives React itself; act() doesn't apply.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

describe('vim keys', () => {
  test('counts, sequences, and a broken sequence falls back to the single key', () => {
    const seen: string[] = [];
    const feed = createKeySequencer();
    const b = {
      j: (n: number) => seen.push(`j${n}`),
      'g g': () => seen.push('gg'),
      G: (n: number) => seen.push(`G${n}`),
    };
    for (const k of ['5', 'j', 'g', 'g', '1', '2', 'G', 'g', 'j']) feed(k, b, 0);
    expect(seen).toEqual(['j5', 'gg', 'G12', 'j1']);
  });
  test('a half-typed sequence expires', () => {
    const seen: string[] = [];
    const feed = createKeySequencer(100);
    feed('g', { 'g g': () => seen.push('gg') }, 0);
    feed('g', { 'g g': () => seen.push('gg') }, 500);
    expect(seen).toEqual([]);
  });
});

describe('rows', () => {
  test('wrapping keeps words whole and styles intact', () => {
    const lines = wrap([{ text: 'hello ' }, { text: 'bold words here', bold: true }], 12);
    expect(lines.map((l) => l.map((s) => s.text).join(''))).toEqual(['hello bold', 'words here']);
    expect(lines[1]?.[0]?.bold).toBe(true);
  });
  test('Markdown headings, lists and show blocks', () => {
    const rows = markdownRows('# T\n\n## Part\n\n- one\n- two\n\n```show a.ts:1-2\ncap\n```\n', {
      width: 40,
      theme: dark,
      show: () => [{ segs: [{ text: 'STOP' }] }],
    });
    const text = rows.map((r) => r.segs.map((s) => s.text).join(''));
    expect(text).toContain('## Part');
    expect(text).toContain('• one');
    expect(text).toContain('STOP');
  });
});

describe('the TUI', () => {
  let repo = '';
  const ctx = () => ({ cwd: repo, home: tempDir() });
  beforeAll(async () => {
    process.env.PRBUDDY_GH = '/nonexistent/gh'; // no network: PR lists fail, branches still work
    repo = await makeFixture();
    await writeFiles(repo, goodDraft);
    await runCommand(save, { branch: 'feat/x', base: 'main' }, ctx());
  });
  let dispose: (() => Promise<void>) | undefined;
  afterEach(async () => dispose?.());

  async function start() {
    const api = localApi(ctx());
    const setup = await testRender(<App api={api} quit={() => {}} theme="dark" />, { width: 120, height: 40 });
    dispose = setup.dispose;
    const named: Record<string, string> = { enter: 'RETURN', esc: 'ESCAPE', space: ' ' };
    const keys = async (...ks: string[]) => {
      for (const k of ks) {
        const ctrl = k.startsWith('C-');
        setup.mockInput.pressKey(named[k] ?? (ctrl ? k.slice(2) : k), { ctrl });
        await setup.renderOnce();
      }
    };
    // Commands run real git in the background: poll frames until the text shows.
    const frame = async (text: string) => {
      for (let i = 0; i < 250; i++) {
        await setup.renderOnce();
        if (setup.captureCharFrame().includes(text)) return;
        await Bun.sleep(20);
      }
      throw new Error(`"${text}" never showed:\n${setup.captureCharFrame()}`);
    };
    return { ...setup, keys, frame, api };
  }

  test('Home lists the branch with its review; enter opens the Brief', async () => {
    const ui = await start();
    await ui.frame('Ready · 0/2 read');
    expect(ui.captureCharFrame()).toContain('Local branches');
    await ui.keys('enter');
    await ui.frame('5 min to review');
    expect(ui.captureCharFrame()).toContain('We need b.');
  });

  test('the walkthrough: stops with their diff; x marks the stop read', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'g', 'w');
    await ui.frame('The new function');
    expect(ui.captureCharFrame()).toContain('src/b.ts:1-3');
    await ui.keys('J', 'x');
    await ui.frame('Walkthrough 1/2');
    const r = await ui.api.call('review', { review: 'branch-feat-x' });
    expect(r.progress.readStops).toEqual(['src/b.ts:1-3']);
  });

  test('Files: select lines with V, comment with c, save with C-s', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'g', 'f');
    await ui.frame('src/b.ts');
    // Down to b.ts's first line: file header (a.ts), hunk, then its lines; jump to the b.ts header instead.
    await ui.keys('J', 'j', 'j', 'V', 'j', 'c');
    await ui.frame('Comment on src/b.ts:1-2');
    await ui.mockInput.typeText('Both lines');
    await ui.keys('C-s');
    await ui.frame('Both lines');
    const r = await ui.api.call('review', { review: 'branch-feat-x' });
    expect(r.comments.find((c) => c.body === 'Both lines')).toMatchObject({
      path: 'src/b.ts',
      line: 1,
      endLine: 2,
      side: 'new',
    });
  });

  test('the Comments panel keeps a suggestion with y', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'space', 'c');
    await ui.frame('Why 1?');
    await ui.keys('f'); // only drafts
    await ui.frame(' draft ');
    await ui.keys('y');
    for (let i = 0; i < 100; i++) {
      const r = await ui.api.call('review', { review: 'branch-feat-x' });
      if (r.comments.some((c) => c.status === 'kept' && c.source === 'suggestion')) return;
      await Bun.sleep(20);
    }
    throw new Error('the suggestion was not kept');
  });

  test('? shows the keys', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('?');
    await ui.frame('mark the stop read');
  });
});
