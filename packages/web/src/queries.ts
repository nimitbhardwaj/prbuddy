import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { type Args, call, type Name } from '~/api';
import type { Comment } from '~/lib';

export const keys = {
  list: ['list'] as const,
  review: (id: string) => ['review', id] as const,
};

/** `enabled: false` reads what's cached without loading: `list` asks GitHub and reads every saved review. */
export const useList = (enabled = true) => useQuery({ queryKey: keys.list, queryFn: () => call('list', {}), enabled });

export const useReview = (id: string) =>
  useQuery({ queryKey: keys.review(id), queryFn: () => call('review', { review: id }) });

/** A command that changes a review, then refreshes it. Errors become toasts. */
export function useReviewAction<N extends Name>(name: N, id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: Omit<Args<N>, 'review'>) => call(name, { ...args, review: id } as Args<N>),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.review(id) }),
    onError: (err) => toast.error(err.message),
  });
}

/** Comments per file, reusing last render's array when a file's comments didn't change (keeps memo working). */
export function useCommentsByFile(comments: Comment[] | undefined): Map<string, Comment[]> {
  const last = useRef(new Map<string, Comment[]>());
  return useMemo(() => {
    const next = new Map<string, Comment[]>();
    for (const c of comments ?? []) if (c.path) next.set(c.path, [...(next.get(c.path) ?? []), c]);
    for (const [path, list] of next) {
      const old = last.current.get(path);
      if (old?.length === list.length && old.every((c, i) => c === list[i])) next.set(path, old);
    }
    last.current = next;
    return next;
  }, [comments]);
}

export const NO_COMMENTS: Comment[] = [];
