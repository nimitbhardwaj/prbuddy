import type { Result } from '~/api';
import type { ReviewData } from '~/lib';

export const review: ReviewData = {
  meta: {
    id: 'branch-feat-x',
    kind: 'branch',
    title: 'Add b',
    headRef: 'feat/x',
    baseRef: 'main',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    mergeBase: 'a'.repeat(40),
    aiAssisted: { commits: 1, total: 1 },
    skipped: { 'bun.lock': 'generated' },
    injection: [],
    rulesEdited: false,
    createdAt: '2026-01-01T00:00:00Z',
  },
  brief: '# Add b\n\n## Why\n\nBecause.\n\n## Where to look\n\n- `src/b.ts:1`\n\n## Risk\n\nlow: tiny.\n',
  walkthrough: {
    markdown: '# Add b\n\n## The helper\n\n```show src/b.ts:1-2\nCap.\n```\n',
    title: 'Add b',
    outline: [{ id: 'the-helper', depth: 2, text: 'The helper', line: 3, stops: ['src/b.ts:1-2'] }],
    stops: [
      { id: 'src/b.ts:1-2', path: 'src/b.ts', start: 1, end: 2, caption: 'Cap.', line: 5, heading: 'the-helper' },
    ],
    notCovered: [],
  },
  files: [
    {
      path: 'src/b.ts',
      status: 'added',
      binary: false,
      additions: 2,
      deletions: 0,
      hunks: [
        {
          header: '@@ -0,0 +1,2 @@',
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          lines: [
            { type: 'add', new: 1, text: 'export const b = 1;' },
            { type: 'add', new: 2, text: 'export const c = 2;' },
          ],
        },
      ],
    },
    { path: 'bun.lock', status: 'added', binary: false, additions: 1, deletions: 0, hunks: [], skipped: 'generated' },
  ],
  comments: [
    {
      id: 's1',
      path: 'src/b.ts',
      line: 1,
      side: 'new',
      body: 'Why 1?',
      author: 'claude',
      source: 'suggestion',
      status: 'draft',
      suggestion: { kind: 'question', why: 'magic', confidence: 'low' },
      createdAt: '',
    },
  ],
  progress: { readStops: [], reviewedFiles: [] },
  threads: [],
};

export const list: Result<'list'> = {
  reviews: [{ id: 'branch-feat-x', title: 'Add b', headSha: 'b'.repeat(40), createdAt: '', read: 0, stops: 1 }],
  openPrs: [],
  requested: [],
  branches: [
    { name: 'feat/x', id: 'branch-feat-x', headSha: 'b'.repeat(40), updatedAt: '', untrustedSubject: 'add b' },
  ],
  ghError: 'gh: not logged in',
};

/** Answers the app's API calls from the data above (or `data`); records what was called. */
export function fakeApi(
  calls: { name: string; body: unknown }[] = [],
  data: { review?: ReviewData; list?: Result<'list'> } = {},
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const name = String(input)
      .replace(/^.*\/api\//, '')
      .replaceAll('/', ' ');
    calls.push({ name, body: JSON.parse(String(init?.body ?? '{}')) });
    const result = name === 'review' ? (data.review ?? review) : name === 'list' ? (data.list ?? list) : {};
    return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}
