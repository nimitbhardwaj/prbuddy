import { useCallback, useEffect, useState } from 'react';
import type { StreamEvent } from '@/commands/define';
import type { Args, Name, Result, TuiApi } from '@/tui/ui';

/** Runs a read command now and on `reload`; keeps the last data while reloading. */
export function useCommand<N extends Name>(api: TuiApi, name: N, args: Args<N>, key: string) {
  const [data, setData] = useState<Result<N>>();
  const [error, setError] = useState<string>();
  const [n, setN] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for args by value
  useEffect(() => {
    let live = true;
    api.call(name, args).then(
      (d) => {
        if (!live) return;
        setData(d);
        setError(undefined);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [api, name, key, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return { data, error, reload };
}

const isConsent = (e: unknown) => (e as { code?: string })?.code === 'consent';

/**
 * Runs Ask or Generate. If the repo hasn't agreed to send code to the agent yet, asks once (`confirm`)
 * and retries with `yes`.
 */
export async function withConsent<N extends 'ask' | 'generate'>(
  api: TuiApi,
  name: N,
  args: Args<N>,
  onEvent: (e: StreamEvent) => void,
  confirm: () => Promise<boolean>,
): Promise<Result<N>> {
  try {
    return await api.stream(name, args, onEvent);
  } catch (err) {
    if (!isConsent(err)) throw err;
    if (!(await confirm())) throw new Error('Not sent: you did not agree.');
    return api.stream(name, { ...args, yes: true }, onEvent);
  }
}
