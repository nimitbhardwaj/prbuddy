import { PrbuddyError } from '@/core/errors';
import { exec } from '@/core/exec';

export function git(cwd: string, args: string[], input?: string): Promise<string> {
  return exec(['git', '-c', 'core.quotePath=false', ...args], { cwd, input });
}

/** Like `git`, but returns null instead of throwing (for "does this exist?" questions). */
export async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await git(cwd, args);
  } catch {
    return null;
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  const out = await tryGit(cwd, ['rev-parse', '--show-toplevel']);
  if (out === null) throw new PrbuddyError('not_a_repo', 'not inside a git repository');
  return out.trim();
}

export async function revParse(cwd: string, ref: string): Promise<string | null> {
  const out = await tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return out?.trim() || null;
}

/** File text at a commit, or null if the path doesn't exist there. */
export function showFile(cwd: string, sha: string, path: string): Promise<string | null> {
  return tryGit(cwd, ['show', `${sha}:${path}`]);
}
