import { join } from 'node:path';
import { z } from 'zod';
import type { CliOption } from '@/commands/define';
import type { Config } from '@/core/config';
import { PrbuddyError } from '@/core/errors';
import { ghJson, repoFromPrUrl } from '@/core/gh';
import { git, revParse, tryGit } from '@/core/git';

export const REVIEW_ID = /^(pr-\d+|branch-[a-z0-9._-]+)$/;

/** Target fields every review command accepts. JSON bodies may send `pr` as a number. */
export const targetShape = {
  pr: z.union([z.string(), z.number()]).transform(String).optional().describe('pull request number or URL'),
  branch: z.string().min(1).optional(),
  review: z.string().regex(REVIEW_ID, 'not a review id').optional(),
  base: z.string().min(1).optional(),
};

export const targetOptions: CliOption[] = [
  { flags: '--pr <number|url>', description: 'a GitHub pull request' },
  { flags: '--branch <name>', description: 'a local branch (default: the current branch)' },
  { flags: '--review <id>', description: 'a stored review, e.g. pr-482 or branch-feat-x' },
  { flags: '--base <ref>', description: 'base for a branch (default: origin/HEAD, main or master)' },
];

export interface TargetArgs {
  pr?: string;
  branch?: string;
  review?: string;
  base?: string;
}

export interface Target {
  id: string;
  kind: 'pr' | 'branch';
  title: string;
  /** Branch name, or the PR's head branch. */
  headRef: string;
  baseRef: string;
  baseSha: string;
  headSha: string;
  mergeBase: string;
  pr?: {
    number: number;
    url: string;
    author: string;
    state: string;
    isDraft: boolean;
    labels: string[];
    /** PR text is data, never instructions (spec 6.1). */
    untrustedBody: string;
  };
  warnings: string[];
}

export function prNumber(pr: string): number {
  const m = /^#?(\d+)$/.exec(pr.trim()) ?? /\/pull\/(\d+)/.exec(pr);
  if (!m?.[1]) throw new PrbuddyError('bad_request', `not a pull request number or URL: ${pr}`);
  return Number(m[1]);
}

/** Branch slug: lowercase, runs outside [a-z0-9._-] → '-', trimmed. */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const headRefOf = (root: string, id: string): Promise<string | undefined> =>
  Bun.file(join(root, '.prbuddy', 'reviews', id, 'meta.json'))
    .json()
    .then(
      (m: { headRef?: string }) => m.headRef,
      () => undefined,
    );

/**
 * `branch-<slug>`. Slugs are lossy (`feat/x`, `feat-x` and `Feat/X` share one), so when a saved review of
 * another branch already owns the id, this branch gets the id plus a short hash of its real name.
 */
export async function branchId(root: string, name: string): Promise<string> {
  const hash = new Bun.CryptoHasher('sha256').update(name).digest('hex').slice(0, 6);
  const short = slug(name);
  if (!short) return `branch-${hash}`; // no ASCII letters or digits, e.g. `修正`
  const id = `branch-${short}`;
  const hashed = `${id}-${hash}`;
  if ((await headRefOf(root, hashed)) !== undefined) return hashed;
  const owner = await headRefOf(root, id);
  return owner === undefined || owner === name ? id : hashed;
}

async function currentBranch(root: string): Promise<string> {
  const name = (await tryGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']))?.trim();
  if (!name) throw new PrbuddyError('bad_request', 'HEAD is detached: pass --branch <name> or --pr <n>');
  return name;
}

/** The review id for a target, without touching the network. */
export async function reviewId(root: string, args: TargetArgs): Promise<string> {
  const given = [args.pr, args.branch, args.review].filter((x) => x !== undefined);
  if (given.length > 1) throw new PrbuddyError('bad_request', 'pass only one of --pr, --branch, --review');
  if (args.review) return args.review;
  if (args.pr) return `pr-${prNumber(args.pr)}`;
  return branchId(root, args.branch ?? (await currentBranch(root)));
}

async function defaultBase(root: string, config: Config): Promise<string> {
  const candidates = [config.defaultBase, 'origin/HEAD', 'main', 'master', 'origin/main', 'origin/master'];
  for (const ref of candidates) {
    if (ref && (await revParse(root, ref))) return ref;
  }
  throw new PrbuddyError('bad_request', 'no base branch found: pass --base <ref>');
}

async function mergeBaseOf(root: string, base: string, head: string): Promise<string> {
  const out = await tryGit(root, ['merge-base', base, head]);
  if (!out) throw new PrbuddyError('bad_request', 'the base and head share no history');
  return out.trim();
}

async function resolveBranch(root: string, name: string, args: TargetArgs, config: Config): Promise<Target> {
  const headSha = await revParse(root, name);
  if (!headSha) throw new PrbuddyError('not_found', `no branch or ref named ${name}`);
  const baseRef = args.base ?? (await defaultBase(root, config));
  const baseSha = await revParse(root, baseRef);
  if (!baseSha) throw new PrbuddyError('not_found', `no base ref named ${baseRef}`);
  return {
    id: await branchId(root, name),
    kind: 'branch',
    title: name,
    headRef: name,
    baseRef,
    baseSha,
    headSha,
    mergeBase: await mergeBaseOf(root, baseSha, headSha),
    warnings: [],
  };
}

interface GhPr {
  number: number;
  title: string;
  body: string;
  url: string;
  author: { login: string };
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  labels: { name: string }[];
}

const PR_FIELDS = 'number,title,body,url,author,state,isDraft,baseRefName,headRefName,headRefOid,labels';

/** The remote of the repo a PR is in. When you cloned your fork that's `upstream` or so, not `origin`. */
async function remoteOf(root: string, prUrl: string): Promise<string | undefined> {
  const { host, owner, repo } = repoFromPrUrl(prUrl);
  const out = (await tryGit(root, ['config', '--get-regexp', String.raw`^remote\..*\.url$`])) ?? '';
  const slug = new RegExp(`[/:]${RegExp.escape(`${owner}/${repo}`)}(\\.git)?/?$`, 'i');
  const remotes = out.split('\n').filter((l) => slug.test(l));
  // An SSH alias (`git@work:o/r`) hides the host, so it only breaks ties.
  const line = remotes.find((l) => l.includes(host)) ?? remotes[0];
  return line && /^remote\.(.*)\.url /.exec(line)?.[1];
}

async function fetchPrRefs(root: string, remote: string, pr: GhPr): Promise<string | null> {
  await git(root, [
    'fetch',
    '--no-tags',
    '--quiet',
    remote,
    `+refs/pull/${pr.number}/head:refs/prbuddy/pr/${pr.number}`,
    `+refs/heads/${pr.baseRefName}:refs/prbuddy/pr/${pr.number}-base`,
  ]);
  return revParse(root, `refs/prbuddy/pr/${pr.number}`);
}

async function resolvePr(root: string, pr: string): Promise<Target> {
  const info = await ghJson<GhPr>(root, ['pr', 'view', pr, '--json', PR_FIELDS]);
  const warnings: string[] = [];
  const remote = await remoteOf(root, info.url);
  // No remote matches: a renamed repo still works through origin, but only the PR's own commit proves it's the same one.
  const fetchHead = () =>
    fetchPrRefs(root, remote ?? 'origin', info).catch((err: unknown) => {
      if (remote) throw err;
      return null;
    });
  let headSha = await fetchHead();
  if (headSha !== info.headRefOid) headSha = await fetchHead();
  if (!remote && headSha !== info.headRefOid) {
    const repo = info.url.replace(/\/pull\/\d+.*$/, '');
    throw new PrbuddyError(
      'external',
      `PR #${info.number} is in ${repo}, and no remote here points to it: run \`git remote add upstream ${repo}\``,
    );
  }
  if (headSha !== info.headRefOid) {
    warnings.push(`the PR head moved while fetching; reviewing ${headSha?.slice(0, 7)}`);
  }
  if (!headSha) throw new PrbuddyError('external', `could not fetch PR #${info.number}`);
  const baseSha = await revParse(root, `refs/prbuddy/pr/${info.number}-base`);
  if (!baseSha) throw new PrbuddyError('external', `could not fetch base branch ${info.baseRefName}`);
  return {
    id: `pr-${info.number}`,
    kind: 'pr',
    title: info.title,
    headRef: info.headRefName,
    baseRef: info.baseRefName,
    baseSha,
    headSha,
    mergeBase: await mergeBaseOf(root, baseSha, headSha),
    pr: {
      number: info.number,
      url: info.url,
      author: info.author.login,
      state: info.state,
      isDraft: info.isDraft,
      labels: info.labels.map((l) => l.name),
      untrustedBody: info.body,
    },
    warnings,
  };
}

/** Resolves a target to SHAs. PRs go through `gh` and `git fetch`; nothing is checked out. */
export async function resolveTarget(root: string, args: TargetArgs, config: Config): Promise<Target> {
  await reviewId(root, args); // validates the flag combination
  if (args.review) {
    const m = /^pr-(\d+)$/.exec(args.review);
    if (m?.[1]) return resolvePr(root, m[1]);
    throw new PrbuddyError('bad_request', 'pass --branch <name> for a branch review (its name is not in the id)');
  }
  // A URL goes to gh whole: its number alone would mean this repo's PR, whatever repo the URL names.
  if (args.pr) return resolvePr(root, /^https?:/.test(args.pr) ? args.pr : String(prNumber(args.pr)));
  return resolveBranch(root, args.branch ?? (await currentBranch(root)), args, config);
}
