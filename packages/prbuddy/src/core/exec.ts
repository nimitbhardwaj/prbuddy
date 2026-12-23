import { PrbuddyError } from '@/core/errors';

export interface ExecOptions {
  cwd: string;
  /** Written to stdin, then stdin is closed. */
  input?: string;
  /** Exit codes besides 0 that aren't failures, e.g. 1 from `grep` for no matches. */
  okCodes?: number[];
}

/** Runs a program with an argument array (never a shell string) and returns stdout; throws on a non-zero exit. */
export async function exec(cmd: string[], { cwd, input, okCodes }: ExecOptions): Promise<string> {
  let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
  try {
    proc = Bun.spawn(cmd, { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  } catch {
    throw new PrbuddyError('external', `${cmd[0]} is not installed or not on PATH`);
  }
  if (input !== undefined) proc.stdin.write(input);
  await proc.stdin.end();
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 && !okCodes?.includes(code)) {
    const name = cmd[0]?.split('/').pop();
    throw new PrbuddyError('external', err.trim().replace(/^fatal: /, '') || `${name} exited with code ${code}`);
  }
  return out;
}
