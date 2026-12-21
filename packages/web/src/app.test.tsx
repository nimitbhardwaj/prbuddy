import { afterEach, describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { mockAllIsIntersecting, setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import { createAppRouter } from '~/router';
import { useTheme, useUi } from '~/store';
import { fakeApi } from '~/test-data';

setupIntersectionMocking(mock as never);
afterEach(cleanup);

function open(path: string) {
  const calls = fakeApi();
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
  test('keeping a suggestion calls comment keep', async () => {
    const { calls } = open('/r/branch-feat-x/files');
    fireEvent.click(await screen.findByRole('button', { name: /Keep/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.name === 'comment keep')?.body).toEqual({ id: 's1', review: 'branch-feat-x' }),
    );
  });

  test('dragging down the line numbers comments on the range', async () => {
    const { calls } = open('/r/branch-feat-x/files');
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

  test('skipped files are grouped and collapsed', async () => {
    open('/r/branch-feat-x/files');
    expect(await screen.findByText(/Skipped \(1\)/)).toBeTruthy();
    expect(screen.queryByText('bun.lock')).toBeNull();
  });
});

describe('home', () => {
  test('saved review shows Open; gh hint when not signed in', async () => {
    open('/');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: /Local branches/ }));
    expect(await screen.findByText(/Ready · 0\/1 read/)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Open PRs/ }));
    expect(await screen.findByText(/gh auth login/)).toBeTruthy();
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
