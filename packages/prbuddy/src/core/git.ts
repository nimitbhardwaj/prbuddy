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

/**
 * The patch between two commits. Every option that shapes it is given here: someone's git config (`diff.noprefix`,
 * a textconv filter, `diff.context`) must not change the paths, code or line numbers prbuddy reads from it.
 */
export function diffPatch(cwd: string, from: string, to: string, context = 3): Promise<string> {
  const plain = ['--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--find-renames'];
  return git(cwd, ['diff', ...plain, '--src-prefix=a/', '--dst-prefix=b/', `-U${context}`, from, to]);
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

/** `path:line:text` matches at a commit, '' for none. A bad regex throws: it must not look like "no matches". */
export function grepAt(cwd: string, sha: string, pattern: string): Promise<string> {
  const args = ['grep', '--no-color', '--no-column', '-n', '-I', '-E', '-e', pattern, sha];
  return exec(['git', '-c', 'core.quotePath=false', ...args], { cwd, okCodes: [1] });
}

/** File text at a commit, or null if the path doesn't exist there. */
export function showFile(cwd: string, sha: string, path: string): Promise<string | null> {
  return tryGit(cwd, ['show', `${sha}:${path}`]);
}
