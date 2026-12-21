import { describe, expect, test } from 'bun:test';
import { stream } from '~/api';
import { langOf, parseRef, patchOf, reviewTime, riskOf, scopeToHunk, threadsByLine } from '~/lib';
import { review } from '~/test-data';

const file = review.files[0];
if (!file) throw new Error('fixture');

const big = {
  ...file,
  status: 'modified' as const,
  hunks: [
    {
      header: '@@ -1,12 +1,12 @@',
      oldStart: 1,
      oldLines: 12,
      newStart: 1,
      newLines: 12,
      lines: Array.from({ length: 12 }, (_, i) =>
        i === 6
          ? [
              { type: 'del' as const, old: 7, text: 'old7' },
              { type: 'add' as const, new: 7, text: 'new7' },
            ]
          : [{ type: 'ctx' as const, old: i + 1, new: i + 1, text: `l${i + 1}` }],
      ).flat(),
    },
  ],
};

describe('patchOf', () => {
  test('whole file as a unified diff', () => {
    expect(patchOf(file)).toBe(
      '--- a/src/b.ts\n+++ b/src/b.ts\n@@ -0,0 +1,2 @@\n+export const b = 1;\n+export const c = 2;',
    );
  });

  test('an excerpt keeps ±3 lines and the removed line, with a recomputed header', () => {
    const p = patchOf(big, { start: 7, end: 7, side: 'new' });
    expect(p.split('\n').slice(2)).toEqual([
      '@@ -4,7 +4,7 @@',
      ' l4',
      ' l5',
      ' l6',
      '-old7',
      '+new7',
      ' l8',
      ' l9',
      ' l10',
    ]);
  });

  test('an excerpt outside every hunk is empty', () => {
    expect(patchOf(big, { start: 40, end: 41, side: 'new' })).toBe('--- a/src/b.ts\n+++ b/src/b.ts\n');
  });
});

test('parseRef', () => {
  expect(parseRef('src/a.ts:10')).toEqual({ path: 'src/a.ts', line: 10 });
  expect(parseRef('src/a.ts:10-12')).toEqual({ path: 'src/a.ts', line: 10, end: 12 });
  expect(parseRef('not a ref')).toBeNull();
});

test('riskOf', () => {
  expect(riskOf(review.brief)).toBe('low');
  expect(riskOf('## Risk\n\nHigh: yes')).toBe('high');
  expect(riskOf('# none')).toBeNull();
});

test('langOf', () => {
  expect(langOf('a/b.tsx')).toBe('tsx');
  expect(langOf('Makefile')).toBe('plaintext');
});

test('threadsByLine groups roots by side and end line, skipping replies and dismissed', () => {
  const base = { author: 'me', source: 'local' as const, createdAt: '', body: '' };
  const map = threadsByLine(
    [
      { ...base, id: 'a', path: 'x.ts', line: 1, endLine: 3, side: 'new', status: 'kept' },
      { ...base, id: 'b', path: 'x.ts', line: 3, status: 'kept' },
      { ...base, id: 'c', path: 'x.ts', line: 3, side: 'old', status: 'kept' },
      { ...base, id: 'd', path: 'x.ts', line: 3, replyTo: 'a', status: 'kept' },
      { ...base, id: 'e', path: 'x.ts', line: 3, status: 'dismissed' },
      { ...base, id: 'f', path: 'y.ts', line: 3, status: 'kept' },
    ],
    'x.ts',
  );
  expect(Object.fromEntries([...map].map(([k, v]) => [k, v.map((c) => c.id)]))).toEqual({
    'new:3': ['a', 'b'],
    'old:3': ['c'],
  });
});

describe('scopeToHunk', () => {
  const twoHunks = {
    ...file,
    hunks: [
      { header: '', oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [] },
      { header: '', oldStart: 20, oldLines: 3, newStart: 21, newLines: 5, lines: [] },
    ],
  };
  const sel = (start: number, end: number, side: 'new' | 'old' = 'new') => ({
    side,
    startLineNumber: start,
    endLineNumber: end,
  });

  test('a drag past the end of its hunk stops at the hunk', () => {
    expect(scopeToHunk(twoHunks, sel(2, 23)).endLineNumber).toBe(4);
  });
  test('a drag upward stops at the start of the hunk', () => {
    expect(scopeToHunk(twoHunks, sel(23, 2)).endLineNumber).toBe(21);
  });
  test('old-side numbers use the old ranges', () => {
    expect(scopeToHunk(twoHunks, sel(21, 30, 'old')).endLineNumber).toBe(22);
  });
  test('a range inside one hunk is unchanged', () => {
    expect(scopeToHunk(twoHunks, sel(22, 24))).toEqual(sel(22, 24));
  });
});

test('review time: about 300 changed lines an hour', () => {
  expect([2, 120, 300, 900].map(reviewTime)).toEqual(['5 min', '25 min', '60 min', '3 h']);
});

test('stream: server events split across chunks, then the result', async () => {
  const sse = [
    'data: {"type":"text","text":"Hel"}\n\n',
    'data: {"type":"tool","name":"Read","detail":"a.ts"}\n\n',
    'data: {"type":"text","text":"lo"}\n\n',
    'data: {"type":"done","result":{"threadId":"t","answer":"Hello"}}\n\n',
  ].join('');
  const bytes = new TextEncoder().encode(sse);
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
          c.close();
        },
      }),
    )) as unknown as typeof fetch;
  const text: string[] = [];
  const result = await stream('ask', { review: 'x', question: 'q' }, (e) => {
    if (e.type === 'text') text.push(e.text);
  });
  expect(text.join('')).toBe('Hello');
  expect(result).toEqual({ threadId: 't', answer: 'Hello' });
});
