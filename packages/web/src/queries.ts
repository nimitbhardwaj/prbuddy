import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { type Args, call, type Name } from '~/api';

export const keys = {
  list: ['list'] as const,
  review: (id: string) => ['review', id] as const,
};

export const useList = () => useQuery({ queryKey: keys.list, queryFn: () => call('list', {}) });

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
