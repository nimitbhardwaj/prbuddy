import type { Api } from '@/commands';
import type { StreamEvent } from '@/commands/define';

export type { Api, StreamEvent };
export type Name = keyof Api;
export type Args<N extends Name> = Api[N]['args'];
export type Result<N extends Name> = Api[N]['result'];

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = 'prbuddy-token';

/** The token arrives once in the opened URL (?t=…); keep it for this tab and drop it from the address bar. */
export function takeToken(): void {
  const url = new URL(window.location.href);
  const t = url.searchParams.get('t');
  if (!t) return;
  sessionStorage.setItem(TOKEN_KEY, t);
  url.searchParams.delete('t');
  window.history.replaceState(null, '', url.toString());
}

function request(name: Name, args: unknown, accept = 'application/json'): Promise<Response> {
  return fetch(`/api/${String(name).replaceAll(' ', '/')}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept,
      authorization: `Bearer ${sessionStorage.getItem(TOKEN_KEY) ?? ''}`,
    },
    body: JSON.stringify(args),
  });
}

async function fail(res: Response): Promise<never> {
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
  throw new ApiError(json.error?.code ?? 'error', json.error?.message ?? res.statusText);
}

/** Runs a prbuddy command through `prbuddy web`'s API: the same command and JSON as `prbuddy <cmd> --json`. */
export async function call<N extends Name>(name: N, args: Args<N>): Promise<Result<N>> {
  const res = await request(name, args);
  if (!res.ok) return fail(res);
  return (await res.json()) as Result<N>;
}

type DoneEvent<N extends Name> =
  { type: 'done'; result: Result<N> } | { type: 'error'; error: { code: string; message: string } };

/** A streaming command (ask, generate) over SSE: progress events, then the same result as `call`. */
export async function stream<N extends 'ask' | 'generate'>(
  name: N,
  args: Args<N>,
  onEvent: (e: StreamEvent) => void,
): Promise<Result<N>> {
  const res = await request(name, args, 'text/event-stream');
  if (!res.ok || !res.body) return fail(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end = buffer.indexOf('\n\n');
    while (end !== -1) {
      const data = buffer
        .slice(0, end)
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      buffer = buffer.slice(end + 2);
      end = buffer.indexOf('\n\n');
      if (!data) continue;
      const event = JSON.parse(data) as StreamEvent | DoneEvent<N>;
      if (event.type === 'done') return event.result;
      if (event.type === 'error') throw new ApiError(event.error.code, event.error.message);
      onEvent(event);
    }
  }
  throw new ApiError('error', 'the stream ended without a result');
}
