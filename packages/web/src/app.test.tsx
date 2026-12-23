import { afterEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { mockAllIsIntersecting, setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import { createAppRouter } from '~/router';
import { useTheme, useUi } from '~/store';
import { fakeApi, list, review } from '~/test-data';

setupIntersectionMocking(mock as never);
afterEach(cleanup);

function open(path: string, data: Parameters<typeof fakeApi>[1] = {}) {
  const calls = fakeApi([], data);
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, calls };
}

describe('review pages', () => {
  for (const tab of ['brief', 'walkthrough', 'files']) {
    test(`${tab} renders, and leaving it for home doesn't crash`, async () => {
      const { router } = open(`/r/branch-feat-x/${tab}`);
      await screen.findAllByText('Add b');
      await act(() => router.navigate({ to: '/' }));
      expect(await screen.findByRole('heading', { name: 'Reviews' })).toBeTruthy();
      expect(screen.queryByText('Something went wrong!')).toBeNull();
    });
  }
});

describe('brief', () => {
  test('chips and refs', async () => {
    open('/r/branch-feat-x/brief');
    expect(await screen.findByText('low risk')).toBeTruthy();
    expect(screen.getByText('1 skipped')).toBeTruthy();
    expect(screen.getByText(/Written by AI/)).toBeTruthy();
    expect(screen.getByText('src/b.ts:1').closest('a')?.getAttribute('href')).toContain('/files');
    expect(screen.getByText(/5 min to review/)).toBeTruthy();
  });
});

describe('after new commits', () => {
  const c = { ...review.files[0], path: 'src/c.ts' } as (typeof review.files)[number];
  const since = {
    ...review,
    meta: { ...review.meta, since: { headSha: 'c'.repeat(40), files: ['src/b.ts'] } },
    files: [...review.files, c],
  };
  test('the brief links to the files changed since the last review', async () => {
    open('/r/branch-feat-x/brief', { review: since });
    const chip = await screen.findByText(/1 changed since ccccccc/);
    expect(chip.closest('a')?.getAttribute('href')).toContain('since=true');
  });
  test('Files can show only those, and back', async () => {
    open('/r/branch-feat-x/files?since=true', { review: since });
    const toggle = await screen.findByRole('button', { name: /1 changed since last review/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTitle('src/c.ts')).toBeNull();
    fireEvent.click(toggle);
    expect(await screen.findByTitle('src/c.ts')).toBeTruthy();
  });
});

describe('walkthrough', () => {
  test('contents tree and a stop card; marking read calls progress', async () => {
    const { calls } = open('/r/branch-feat-x/walkthrough');
    expect((await screen.findAllByText('The helper')).length).toBeGreaterThan(0);
    expect(screen.getByText('Cap.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    await waitFor(() =>
      expect(calls.find((c) => c.name === 'progress')?.body).toEqual({ read: 'src/b.ts:1-2', review: 'branch-feat-x' }),
    );
  });

  test("a stop's diff loads only once it scrolls near the viewport", async () => {
    open('/r/branch-feat-x/walkthrough');
    await screen.findByText('Cap.');
    const card = document.querySelector('[data-stop]');
    expect(card?.querySelector('[data-line-new-num]')).toBeNull();
    act(() => mockAllIsIntersecting(true));
    await waitFor(() => expect(card?.querySelector('[data-line-new-num="1"]')).toBeTruthy());
  });

  test('a stop card is not rebuilt when unrelated UI state changes', async () => {
    open('/r/branch-feat-x/walkthrough');
    await screen.findByText('Cap.');
    const card = document.querySelector('[data-stop]');
    act(() => useUi.setState({ panelTab: useUi.getState().panelTab === 'ask' ? 'comments' : 'ask' }));
    expect(card?.isConnected).toBe(true);
  });
});

describe('files', () => {
  /** Waits for the file sections, then scrolls every diff into view. */
  const scrolled = async () => {
    await waitFor(() => expect(document.querySelector('[data-file]')).toBeTruthy());
    act(() => mockAllIsIntersecting(true));
  };
  const two = {
    ...review,
    files: [...review.files, { ...review.files[0], path: 'src/c.ts' } as (typeof review.files)[number]],
  };

  test('every file is on one page, one after another; diffs load as you reach them', async () => {
    open('/r/branch-feat-x/files', { review: two });
    await waitFor(() => expect(document.querySelectorAll('[data-file]')).toHaveLength(3));
    expect([...document.querySelectorAll('[data-file]')].map((e) => e.getAttribute('data-file'))).toEqual([
      'src/b.ts',
      'src/c.ts',
      'bun.lock',
    ]);
    expect(document.querySelector('[data-line-new-num="1"]')).toBeNull();
    act(() => mockAllIsIntersecting(true));
    expect(document.querySelectorAll('[data-file="src/c.ts"] [data-line-new-num="1"]').length).toBeGreaterThan(0);
  });

  test('picking a file in the list scrolls to it', async () => {
    const seen: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.getAttribute('data-file') ?? '');
    };
    try {
      open('/r/branch-feat-x/files', { review: two });
      fireEvent.click(await screen.findByTitle('src/c.ts'));
      await waitFor(() => expect(seen).toContain('src/c.ts'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  test('reviewed and skipped files start folded', async () => {
    open('/r/branch-feat-x/files', { review: { ...two, progress: { readStops: [], reviewedFiles: ['src/b.ts'] } } });
    await scrolled();
    expect(document.querySelector('[data-file="src/b.ts"] [data-line-new-num="1"]')).toBeNull();
    expect(document.querySelector('[data-file="src/c.ts"] [data-line-new-num="1"]')).toBeTruthy();
    const b = document.querySelector('[data-file="src/b.ts"]') as HTMLElement;
    fireEvent.click(within(b).getByRole('button', { name: 'Expand' }));
    act(() => mockAllIsIntersecting(true));
    expect(b.querySelector('[data-line-new-num="1"]')).toBeTruthy();
    expect(
      within(document.querySelector('[data-file="bun.lock"]') as HTMLElement).getByRole('button', { name: 'Expand' }),
    ).toBeTruthy();
  });

  test('keeping a suggestion calls comment keep', async () => {
    const { calls } = open('/r/branch-feat-x/files');
    await scrolled();
    fireEvent.click(await screen.findByRole('button', { name: /Keep/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.name === 'comment keep')?.body).toEqual({ id: 's1', review: 'branch-feat-x' }),
    );
  });

  test('dragging down the line numbers comments on the range', async () => {
    const { calls } = open('/r/branch-feat-x/files');
    await scrolled();
    await screen.findByRole('button', { name: /Keep/ });
    const num = (n: number) => document.querySelector(`[data-line-new-num="${n}"]`) as Element;
    fireEvent.mouseDown(num(1));
    fireEvent.mouseOver(num(2));
    fireEvent.mouseUp(document);
    const plus = num(2).closest('tr')?.querySelector('.diff-add-widget') as Element;
    fireEvent.mouseDown(plus);
    expect(await screen.findByText('Lines 1-2')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Leave a comment'), { target: { value: 'Both lines' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() =>
      expect(calls.find((c) => c.name === 'comment add')?.body).toEqual({
        body: 'Both lines',
        path: 'src/b.ts',
        line: 1,
        endLine: 2,
        side: 'new',
        review: 'branch-feat-x',
      }),
    );
  });

  test('a suggested change shows under its comment', async () => {
    const withFix = { ...review, comments: review.comments.map((c) => ({ ...c, fix: 'export const b = 2;' })) };
    open('/r/branch-feat-x/files', { review: withFix });
    await scrolled();
    expect(await screen.findByText(/Suggested change/)).toBeTruthy();
    expect(screen.getByText('export const b = 2;')).toBeTruthy();
  });

  test('skipped files are grouped and collapsed', async () => {
    open('/r/branch-feat-x/files');
    expect(await screen.findByText(/Skipped \(1\)/)).toBeTruthy();
    expect(within(document.querySelector('aside') as HTMLElement).queryByText('bun.lock')).toBeNull();
  });
});

describe('home', () => {
  test('opens on the first tab that has something in it', async () => {
    open('/');
    await screen.findByText(/Ready · 0\/1 read/);
    expect(screen.getByRole('tab', { name: /Local branches/ }).getAttribute('aria-selected')).toBe('true');
  });

  test('saved review shows Open; gh hint when not signed in', async () => {
    open('/');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /Local branches/ }));
    expect(await screen.findByText(/Ready · 0\/1 read/)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Open PRs/ }));
    expect(await screen.findByText(/gh auth login/)).toBeTruthy();
  });
});

describe('generate', () => {
  test('the row keeps its progress while the agent writes text, so it cannot be started twice', async () => {
    open('/', { list: { ...list, reviews: [] } });
    const button = await screen.findByRole('button', { name: 'Generate' });
    const real = globalThis.fetch;
    let send = (_: unknown) => {};
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (!String(url).endsWith('/generate')) return real(url, init);
      const body = new ReadableStream({
        start(c) {
          send = (e) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByText('Generating…')).toBeTruthy());
      await act(async () => send({ type: 'tool', name: 'Bash', detail: 'prbuddy diff' }));
      expect(await screen.findByText('Bash prbuddy diff')).toBeTruthy();
      await act(async () => send({ type: 'text', text: 'Now I will…' }));
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(screen.queryByText('Bash prbuddy diff')).toBeTruthy();
    } finally {
      globalThis.fetch = real;
      useUi.setState({ generating: {} });
    }
  });
});

describe('side panel', () => {
  test('an unsent question survives switching to Comments and closing the panel', async () => {
    useUi.setState({ panelTab: 'ask', panelOpen: true });
    open('/r/branch-feat-x/brief');
    const box = () => screen.getByPlaceholderText('Ask about this change…') as HTMLTextAreaElement;
    await screen.findByPlaceholderText('Ask about this change…');
    fireEvent.change(box(), { target: { value: 'why?' } });
    act(() => useUi.setState({ panelTab: 'comments' }));
    act(() => useUi.setState({ panelOpen: false }));
    act(() => useUi.setState({ panelTab: 'ask', panelOpen: true }));
    expect(box().value).toBe('why?');
  });
});

describe('command menu', () => {
  test('loads the list only once opened', async () => {
    const { calls } = open('/r/branch-feat-x/brief');
    await screen.findByText('low risk');
    expect(calls.some((c) => c.name === 'list')).toBe(false);
    act(() => useUi.setState({ commandOpen: true }));
    await waitFor(() => expect(calls.some((c) => c.name === 'list')).toBe(true));
    act(() => useUi.setState({ commandOpen: false }));
  });
});

describe('theme', () => {
  const setSystem = (scheme: 'dark' | 'light') => {
    window.matchMedia = ((q: string) => ({
      matches: q.includes(scheme),
      addEventListener() {},
      removeEventListener() {},
    })) as never;
  };

  for (const scheme of ['dark', 'light'] as const) {
    test(`follows the system (${scheme}), and toggling back returns to system`, async () => {
      setSystem(scheme);
      useUi.setState({ theme: 'system' });
      open('/');
      await screen.findByRole('heading', { name: 'Reviews' });
      expect(document.documentElement.classList.contains('dark')).toBe(scheme === 'dark');
      const { result } = renderHook(() => useTheme());
      act(() => result.current.toggle());
      expect(useUi.getState().theme).toBe(scheme === 'dark' ? 'light' : 'dark');
      act(() => result.current.toggle());
      expect(useUi.getState().theme).toBe('system');
    });
  }
});
