/** @jsxImportSource @opentui/react */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { testRender } from '@opentui/react/test-utils';
import { runCommand, type StreamEvent } from '@/commands/define';
import { save } from '@/commands/save';
import { goodDraft, makeFixture, tempDir, writeFiles } from '@/testing';
import { App } from '@/tui/app';
import { localApi } from '@/tui/index';
import { createKeySequencer } from '@/tui/keys';
import { commentMarkdown, diffRows, markdownRows, wrap } from '@/tui/rows';
import { dark } from '@/tui/theme';
import type { TuiApi } from '@/tui/ui';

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
  test('a handler can tell 1G (first row) from G (last row)', () => {
    const seen: unknown[] = [];
    const feed = createKeySequencer();
    const b = { G: (n: number, given: boolean) => seen.push([n, given]) };
    for (const k of ['G', '1', 'G']) feed(k, b, 0);
    expect(seen).toEqual([
      [1, false],
      [1, true],
    ]);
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
  test('wide characters take two columns', () => {
    const lines = wrap([{ text: '日本語日本語日本語' }], 10).map((l) => l.map((s) => s.text).join(''));
    expect(lines.join('')).toBe('日本語日本語日本語');
    for (const l of lines) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(10);
  });
  test('a long code line wraps: nothing in a diff is cut off', () => {
    const text = `const a = 1;${' '.repeat(100)}steal(secrets);`;
    const line = { type: 'add' as const, new: 1, text };
    const hunk = { header: '', oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [line] };
    const file = { path: 'a.ts', status: 'added' as const, binary: false, additions: 1, deletions: 0, hunks: [hunk] };
    const rows = diffRows(file, [], 60, dark).filter((r) => r.ref?.kind === 'line');
    expect(
      rows
        .map((r) =>
          r.segs
            .slice(2)
            .map((s) => s.text)
            .join(''),
        )
        .join(''),
    ).toBe(text);
    for (const r of rows) expect(r.ref).toEqual({ kind: 'line', path: 'a.ts', line: 1, side: 'new' });
  });
  test('Markdown headings, lists and show blocks', () => {
    const rows = markdownRows('# T\n\n## Part\n\n- one\n- two\n\n```show a.ts:1-2\ncap\n```\n', {
      width: 40,
      theme: dark,
      show: () => [{ segs: [{ text: 'STOP' }] }],
    });
    const text = rows.map((r) => r.segs.map((s) => s.text).join(''));
    expect(text.find((l) => l.includes('Part'))).toMatch(/^ {2}▍ Part ─+$/);
    expect(text).toContain('  • one');
    expect(text).toContain('STOP');
  });

  test('Markdown shows no syntax: tables, tasks, code, links, and it all fits', () => {
    const md = [
      '| Case | Result |\n| --- | ---: |\n| `ok` | a **long** cell that has to wrap in its own column |',
      '- [x] done\n- [ ] todo\n  - nested',
      '```ts\nconst a = 1; // a line much too long for forty columns\n```',
      '~~old~~ [docs](https://evil.example/x) and Promise<Token>',
    ].join('\n\n');
    const rows = markdownRows(md, { width: 40, theme: dark });
    const text = rows.map((r) => r.segs.map((s) => s.text).join(''));
    const all = text.join('\n');
    expect(all).not.toMatch(/\*\*|~~|```|---|\[x\]|\| /);
    expect(all).toContain('✓ done');
    expect(all).toContain('○ todo');
    expect(all).toContain('    ◦ nested');
    expect(all.replace(/\s+/g, ' ')).toContain('docs (https://evil.example/x)');
    expect(all).toContain('Promise<Token>');
    for (const line of text) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    const segs = rows.flatMap((r) => r.segs);
    expect(segs.find((s) => s.text === 'const')?.fg).toBe(dark.code.keyword);
  });

  test('a link shows its address unless the label is the address', () => {
    const text = (md: string) =>
      markdownRows(md, { width: 90, theme: dark })
        .map((r) =>
          r.segs
            .map((s) => s.text)
            .join('')
            .trim(),
        )
        .join(' ');
    expect(text('[github.com](https://evil.example/github.com)')).toBe('github.com (https://evil.example/github.com)');
    expect(text('[docs][1]\n\n[1]: https://evil.example')).toBe('docs (https://evil.example)');
    expect(text('[http://a.example](https://a.example)')).toBe('http://a.example (https://a.example)');
    expect(text('<https://a.example/x> and me@a.example')).toBe('https://a.example/x and me@a.example');
  });

  test('a comment is Markdown too, with its line breaks kept', () => {
    const text = commentMarkdown('use `x`\nnot **y**', 40, dark).map((r) => r.segs.map((s) => s.text).join(''));
    expect(text).toEqual(['use x', 'not y']);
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

  async function start(fake: Partial<TuiApi> = {}, quit = () => {}) {
    const api = { ...localApi(ctx()), ...fake };
    const setup = await testRender(<App api={api} quit={quit} theme="dark" />, { width: 120, height: 40 });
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
    const frame = async (text: string, shown = true) => {
      for (let i = 0; i < 200; i++) {
        await setup.renderOnce();
        if (setup.captureCharFrame().includes(text) === shown) return;
        await Bun.sleep(20);
      }
      throw new Error(`"${text}" never ${shown ? 'showed' : 'went away'}:\n${setup.captureCharFrame()}`);
    };
    return { ...setup, keys, frame, api };
  }

  test('Home lists the branch with its review; enter opens the Brief', async () => {
    const ui = await start();
    await ui.frame('Ready · 0/2 read');
    expect(ui.captureCharFrame()).toContain('Local branches');
    await ui.keys('enter');
    await ui.frame('≈ 5 min');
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

  test('refusing consent sends nothing and frees the row; the message goes at the next key', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('R');
    await ui.frame('Send code to your agent?');
    await ui.keys('esc');
    await ui.frame('Not sent: you did not agree.');
    await ui.frame('Ready');
    await ui.keys('j');
    expect(ui.captureCharFrame()).not.toContain('Not sent');
  });

  test('a running Generate survives opening a review, and q asks before stopping it', async () => {
    let started = 0;
    let quits = 0;
    const stream = () => {
      started++;
      return new Promise<never>(() => {});
    };
    const ui = await start({ stream }, () => quits++);
    await ui.frame('Ready');
    await ui.keys('R');
    await ui.frame('Generating…');
    await ui.keys('enter');
    await ui.frame('to review');
    await ui.keys('q');
    await ui.frame('Generating…');
    await ui.keys('R');
    expect(started).toBe(1);
    await ui.keys('q');
    await ui.frame('still generating');
    await ui.keys('esc');
    await ui.frame('still generating', false);
    await ui.keys(':', 'q', 'enter');
    await ui.frame('still generating');
    expect(quits).toBe(0);
    await ui.keys('y');
    expect(quits).toBe(1);
  });

  test('Ask: a starter fills the box; the answer survives a look at Comments; o opens its code', async () => {
    const asked: string[] = [];
    let finish = () => {};
    const ui = await start({
      stream: (async (_: string, args: { question: string }, onEvent: (e: StreamEvent) => void) => {
        asked.push(args.question);
        onEvent({ type: 'tool', name: 'Bash', detail: 'prbuddy show src/b.ts' });
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        const file = join(repo, '.prbuddy/reviews/branch-feat-x/ask/t1.json');
        const at = new Date().toISOString();
        const messages = [
          { role: 'user', text: args.question, at },
          { role: 'assistant', text: 'It returns **1**: see `src/b.ts:2`.', at },
        ];
        await Bun.write(file, JSON.stringify({ id: 't1', agent: 'claude', createdAt: at, messages }));
        return { threadId: 't1', answer: '' };
      }) as never,
    });
    await ui.frame('Ready');
    await ui.keys('enter', 'space', 'a');
    await ui.frame('Write my own question');
    await ui.keys('j', 'enter');
    await ui.frame('stop typing');
    expect(asked).toEqual([]); // picking one doesn't send it
    await ui.keys('enter');
    await ui.frame('prbuddy show src/b.ts');
    expect(asked).toEqual(['What is the riskiest part of this change?']);
    await ui.keys('space', 'c');
    await ui.frame('Why 1?');
    await ui.keys('space', 'a');
    await ui.frame('prbuddy show src/b.ts');
    finish();
    await ui.frame('It returns 1: see src/b.ts:2.');
    await ui.keys('o');
    await cursorAt(ui, 'src/b.ts:2');
  });

  test('the push preview shows everything that will be posted', async () => {
    const real = localApi(ctx());
    const long = `First line\n\nsecond paragraph ${'word '.repeat(30)}END\n\n\`\`\`suggestion\n  fixed();\n\`\`\``;
    const ui = await start({
      call: (async (name: string, args: never) => {
        if (name === 'gh push')
          return {
            posted: false,
            review: { body: 'Overall\nmore overall', comments: [{ path: 'src/b.ts', line: 2, body: long }] },
            replies: [{ replyTo: 'gh-1', body: 'reply one\nreply two' }],
            outdated: [],
          };
        const r = await real.call(name as 'review', args);
        return name === 'review' ? { ...r, meta: { ...r.meta, pr: { number: 7, url: '' } } } : r;
      }) as never,
    });
    await ui.frame('Ready');
    await ui.keys('enter', 'space', 'c');
    await ui.frame('Why 1?');
    await ui.keys('P');
    await ui.frame('Push 2 comment(s)');
    for (const part of ['more overall', 'END', '  fixed();', '```suggestion', 'reply two'])
      expect(ui.captureCharFrame()).toContain(part);
  });

  test('Ask: letters are text while typing, and a failed question comes back', async () => {
    const ui = await start({ stream: () => Promise.reject(new Error('agent is out')) });
    await ui.frame('Ready');
    await ui.keys('enter', 'space', 'a');
    await ui.frame('Ask about this change…');
    await ui.keys('n', 'i');
    await ui.frame('stop typing');
    await ui.mockInput.typeText('quick jq?');
    await ui.keys('C-j');
    await ui.mockInput.typeText('line two');
    await ui.frame('line two');
    expect(ui.captureCharFrame()).not.toContain('jq?line'); // C-j starts a line
    await ui.mockMouse.click(5, 20); // leaving by mouse gives the keys back and keeps the text
    await ui.frame('stop typing', false);
    await ui.keys('space', 'a', 'i');
    await ui.frame('stop typing');
    await ui.keys('enter');
    await ui.frame('agent is out');
    await ui.frame('quick jq?');
  });

  /** Where the cursor is, as the comment dialog names it. */
  const cursorAt = async (ui: Awaited<ReturnType<typeof start>>, where: string) => {
    await ui.keys('c');
    await ui.frame(`Comment on ${where} `);
    await ui.keys('esc');
    await ui.frame('Comment on', false); // a key right after esc would read as Alt+key
  };

  test('counts: 2J goes two stops on, 1G to the top', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'g', 'w');
    await ui.frame('The new function');
    await ui.keys('2', 'J', 'j');
    await cursorAt(ui, 'src/a.ts:7');
    await ui.keys('g', 'f', 'G', '1', 'G', 'j', 'j');
    await cursorAt(ui, 'src/a.ts:7');
  });

  test('a comment opens at its line every time, and never pulls the cursor back later', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'space', 'c');
    await ui.frame('Why 1?');
    await ui.keys('enter');
    await cursorAt(ui, 'src/b.ts:2');
    await ui.keys('g', 'g', 'j', 'j', 'c');
    await ui.frame('Comment on src/a.ts:7');
    await ui.mockInput.typeText('Adds a row');
    await ui.keys('C-s');
    await ui.frame('┃ Adds a row');
    await cursorAt(ui, 'src/a.ts:7');
    await ui.keys('space', 'c', 'enter');
    await cursorAt(ui, 'src/b.ts:2');
  });

  test('unfolding keeps your line; folding goes to the file header', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'g', 'f');
    await ui.frame('src/b.ts');
    await ui.keys('J', 'j', 'j', 'z', 'o');
    await cursorAt(ui, 'src/b.ts:1');
    await ui.keys('z', 'R');
    await cursorAt(ui, 'src/b.ts:1');
    await ui.keys('z', 'M', 'c');
    await ui.frame('Move to a diff line');
    await ui.keys('z', 'a', 'j', 'j');
    await cursorAt(ui, 'src/b.ts:1');
  });

  test('marking a file reviewed leaves the cursor on it, not somewhere in the next file', async () => {
    const ui = await start();
    await ui.frame('Ready');
    await ui.keys('enter', 'g', 'f');
    await ui.frame('src/b.ts');
    await ui.keys('j', 'j', 'j', 'j', 'x');
    await ui.frame('✓ reviewed');
    await ui.keys('c');
    await ui.frame('Move to a diff line');
    await ui.keys('J', 'j', 'j');
    await cursorAt(ui, 'src/b.ts:1');
  });
});
