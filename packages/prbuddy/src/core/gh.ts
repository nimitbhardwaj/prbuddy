import { PrbuddyError } from '@/core/errors';
import { exec } from '@/core/exec';

/** The `gh` binary. Tests point PRBUDDY_GH at a fake script. */
const ghBin = () => process.env.PRBUDDY_GH ?? 'gh';

export async function gh(cwd: string, args: string[], input?: string): Promise<string> {
  try {
    return await exec([ghBin(), ...args], { cwd, input });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hint = /auth login|not logged|authenticat/i.test(message) ? ' (run `gh auth login`)' : '';
    throw new PrbuddyError('external', `gh: ${message}${hint}`);
  }
}

export async function ghJson<T>(cwd: string, args: string[], input?: string): Promise<T> {
  return JSON.parse(await gh(cwd, args, input)) as T;
}

export interface RepoRef {
  host: string;
  owner: string;
  repo: string;
}

/** `https://github.example.com/o/r/pull/12` → host, owner, repo. */
export function repoFromPrUrl(url: string): RepoRef {
  const m = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/.exec(url);
  if (!m?.[1] || !m[2] || !m[3]) throw new PrbuddyError('bad_request', `not a pull request URL: ${url}`);
  return { host: m[1], owner: m[2], repo: m[3] };
}

/** Args that point `gh api` at the PR's host (GitHub Enterprise too). */
export function apiArgs(ref: RepoRef, path: string): string[] {
  return ['api', '--hostname', ref.host, `repos/${ref.owner}/${ref.repo}/${path}`];
}
