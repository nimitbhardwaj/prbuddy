import { apiArgs, ghJson, repoFromPrUrl } from '@/core/gh';
import type { Comment } from '@/core/store';

interface GhReviewComment {
  id: number;
  path: string;
  line: number | null;
  original_line: number | null;
  start_line: number | null;
  side: 'LEFT' | 'RIGHT';
  body: string;
  user: { login: string } | null;
  in_reply_to_id?: number;
  created_at: string;
}

export interface GithubComment {
  githubId: number;
  path: string;
  line: number;
  endLine?: number;
  side: 'new' | 'old';
  author: string;
  untrustedBody: string;
  replyTo?: number;
  outdated: boolean;
  createdAt: string;
}

/** Review comments on a PR. Bodies are untrusted text. */
export async function pullGithubComments(root: string, prUrl: string): Promise<GithubComment[]> {
  const ref = repoFromPrUrl(prUrl);
  const n = /\/pull\/(\d+)/.exec(prUrl)?.[1];
  const pages = await ghJson<GhReviewComment[][]>(root, [
    ...apiArgs(ref, `pulls/${n}/comments?per_page=100`),
    '--paginate',
    '--slurp',
  ]);
  return pages.flat().map((c) => {
    const line = c.line ?? c.original_line ?? 1;
    return {
      githubId: c.id,
      path: c.path,
      line,
      ...(c.start_line && c.start_line !== line ? { line: c.start_line, endLine: line } : {}),
      side: c.side === 'LEFT' ? 'old' : 'new',
      author: c.user?.login ?? 'ghost',
      untrustedBody: c.body,
      ...(c.in_reply_to_id ? { replyTo: c.in_reply_to_id } : {}),
      outdated: c.line === null,
      createdAt: c.created_at,
    };
  });
}

/** Your login on the PR's host, or null when gh can't say (a CI token has no user). */
export async function githubLogin(root: string, prUrl: string): Promise<string | null> {
  const { host } = repoFromPrUrl(prUrl);
  const user = await ghJson<{ login?: string }>(root, ['api', '--hostname', host, 'user']).catch(() => null);
  return user?.login ?? null;
}

const sameText = (a: string, b: string) => a.replaceAll('\r\n', '\n').trim() === b.replaceAll('\r\n', '\n').trim();

/**
 * The comment you pushed that `g` is, if any.
 * ponytail: matched by author, file and text, as a pending review has no comment ids yet; the same line wins between
 * equal texts (GitHub moves lines as commits land, so it can't be required).
 */
function pushedAs(g: GithubComment, comments: Comment[], me: string | null): Comment | undefined {
  const replyTo = g.replyTo ? `gh-${g.replyTo}` : undefined;
  const same = comments.filter(
    (c) =>
      c.status === 'pushed' && c.path === g.path && c.replyTo === replyTo && sameText(postedBody(c), g.untrustedBody),
  );
  const sameLine = same.find((c) => (c.endLine ?? c.line) === (g.endLine ?? g.line));
  if (me === null) return sameLine;
  return g.author.toLowerCase() === me.toLowerCase() ? (sameLine ?? same[0]) : undefined;
}

/**
 * Merges pulled GitHub comments into ours: updates known ones by githubId, adds new ones. One you pushed from here
 * becomes the GitHub comment, so it isn't listed twice and replies to it stay in its thread. `me` is your GitHub
 * login; without it, only a comment on the same line counts as yours.
 */
export function mergeGithubComments(
  comments: Comment[],
  pulled: GithubComment[],
  me: string | null,
): { comments: Comment[]; added: number } {
  const byGithubId = new Map(comments.filter((c) => c.githubId).map((c) => [c.githubId, c]));
  let added = 0;
  for (const g of pulled) {
    const fields = {
      path: g.path,
      line: g.line,
      ...(g.endLine ? { endLine: g.endLine } : {}),
      side: g.side,
      body: g.untrustedBody,
      author: g.author,
      outdated: g.outdated,
      ...(g.replyTo ? { replyTo: `gh-${g.replyTo}` } : {}),
    };
    const known = byGithubId.get(g.githubId);
    if (known) {
      Object.assign(known, fields);
      continue;
    }
    const id = `gh-${g.githubId}`;
    const fresh = { id, ...fields, source: 'github', status: 'resolved', githubId: g.githubId } as const;
    const mine = pushedAs(g, comments, me);
    if (mine) {
      for (const c of comments) if (c.replyTo === mine.id) c.replyTo = id;
      delete mine.fix; // GitHub's body has it
      delete mine.suggestion;
      delete mine.endLine;
      Object.assign(mine, fresh);
    } else {
      comments.push({ ...fresh, createdAt: g.createdAt });
      added++;
    }
  }
  return { comments, added };
}

export interface ReviewPayload {
  commit_id: string;
  body: string;
  event?: 'COMMENT';
  comments: {
    path: string;
    line: number;
    side: 'LEFT' | 'RIGHT';
    start_line?: number;
    start_side?: 'LEFT' | 'RIGHT';
    body: string;
  }[];
}

/** A GitHub suggested change block. The fence is longer than any backtick run in the code, so code can't close it. */
export function suggestionBlock(fix: string): string {
  const fence = '`'.repeat(Math.max(2, ...[...fix.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  const code = fix.replace(/\n$/, '');
  return `${fence}suggestion\n${code === '' ? '' : `${code}\n`}${fence}`;
}

/** A comment's text as posted: its body, plus its suggested change if it has one. */
export const postedBody = (c: Comment) =>
  c.fix !== undefined && c.side !== 'old' ? `${c.body}\n\n${suggestionBlock(c.fix)}` : c.body;

/**
 * Kept line comments (not replies) → one GitHub review. The overall comment becomes its body. Outdated comments
 * are left out: GitHub rejects the whole review if one comment's line isn't in the diff.
 */
export function buildReview(
  comments: Comment[],
  headSha: string,
  submit: boolean,
): { payload: ReviewPayload; included: Comment[]; outdated: Comment[] } {
  const pending = comments.filter((c) => c.status === 'kept' && c.source !== 'github' && !c.replyTo);
  const overall = pending.find((c) => !c.path);
  const lineComments = pending.filter((c) => c.path && c.line && !c.outdated);
  const payload: ReviewPayload = {
    commit_id: headSha,
    body: overall?.body ?? '',
    comments: lineComments.map((c) => {
      const side = c.side === 'old' ? 'LEFT' : 'RIGHT';
      const end = c.endLine ?? c.line ?? 1;
      return {
        path: c.path ?? '',
        line: end,
        side,
        ...(c.endLine && c.line && c.endLine !== c.line ? { start_line: c.line, start_side: side } : {}),
        body: postedBody(c),
      };
    }),
  };
  if (submit) payload.event = 'COMMENT';
  const outdated = pending.filter((c) => c.path && c.line && c.outdated);
  return { payload, included: overall ? [overall, ...lineComments] : lineComments, outdated };
}
