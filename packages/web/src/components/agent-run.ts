import { useState } from 'react';
import { ApiError } from '~/api';

/** Runs an agent call; if the repo hasn't agreed to send code yet, asks once and retries with `yes`. */
export function useConsent() {
  const [pending, setPending] = useState<((yes: boolean) => void) | null>(null);
  const run = async <T>(fn: (yes: boolean) => Promise<T>): Promise<T> => {
    try {
      return await fn(false);
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== 'consent') throw err;
      const agreed = await new Promise<boolean>((resolve) => setPending(() => resolve));
      setPending(null);
      if (!agreed) throw new ApiError('cancelled', 'Not sent: you did not agree.');
      return fn(true);
    }
  };
  return { run, asking: pending !== null, answer: (yes: boolean) => pending?.(yes) };
}
