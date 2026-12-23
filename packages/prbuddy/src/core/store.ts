import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { PrbuddyError } from '@/core/errors';
import { REVIEW_ID, type Target } from '@/core/target';

export const sideSchema = z.enum(['new', 'old']);

const commentSchema = z.object({
  id: z.string(),
  path: z.string().optional(),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  side: sideSchema.optional(),
  body: z.string(),
  replyTo: z.string().optional(),
  /** 'me', 'claude' (a suggestion), or a GitHub login. */
  author: z.string(),
  source: z.enum(['local', 'suggestion', 'github']),
  status: z.enum(['draft', 'kept', 'dismissed', 'pushed', 'resolved']),
  /** For suggestions: kind, evidence and confidence, shown only to the reviewer. */
  suggestion: z.object({ kind: z.string(), why: z.string(), confidence: z.string() }).optional(),
  /** A suggested change: the exact new text of lines line..endLine (new side). On GitHub, a one-click commit. */
  fix: z.string().optional(),
  githubId: z.number().optional(),
  outdated: z.boolean().optional(),
  createdAt: z.string(),
});
export type Comment = z.infer<typeof commentSchema>;

export const progressSchema = z.object({
  readStops: z.array(z.string()).default([]),
  reviewedFiles: z.array(z.string()).default([]),
});

const metaSchema = z.object({
  id: z.string(),
  kind: z.enum(['pr', 'branch']),
  title: z.string(),
  headRef: z.string(),
  baseRef: z.string(),
  baseSha: z.string(),
  headSha: z.string(),
  mergeBase: z.string(),
  pr: z
    .object({ number: z.number(), url: z.string(), author: z.string(), state: z.string(), isDraft: z.boolean() })
    .optional(),
  aiAssisted: z.object({ commits: z.number(), total: z.number() }),
  skipped: z.record(z.string(), z.enum(['review-md', 'generated'])),
  injection: z.array(z.object({ where: z.string(), text: z.string() })),
  rulesEdited: z.boolean(),
  /** After a regenerate on new commits: the head reviewed before, and the changed files it touched since. */
  since: z.object({ headSha: z.string(), files: z.array(z.string()) }).optional(),
  createdAt: z.string(),
});
export type Meta = z.infer<typeof metaSchema>;

export const prbuddyDir = (root: string) => join(root, '.prbuddy');

export function reviewDir(root: string, id: string): string {
  if (!REVIEW_ID.test(id)) throw new PrbuddyError('bad_request', `not a review id: ${id}`);
  return join(root, '.prbuddy', 'reviews', id);
}

/** Where the agent writes a review's brief, walkthrough and suggestions before `prbuddy save` checks and stores them. */
export const draftDir = (root: string, id: string) => join(reviewDir(root, id), 'draft');

/**
 * The target `prbuddy diff` resolved, so `save` stores the commit the agent actually read, even if the branch
 * or PR moves meanwhile. Kept beside the draft, not in it: the agent may write drafts, not this.
 */
const pinnedPath = (root: string, id: string) => join(reviewDir(root, id), 'draft-target.json');

export const pinTarget = (root: string, target: Target) => writeJson(pinnedPath(root, target.id), target);

export async function pinnedTarget(root: string, id: string): Promise<Target | null> {
  const text = await readText(pinnedPath(root, id));
  return text === null ? null : (JSON.parse(text) as Target);
}

/** Creates `.prbuddy/` with a `.gitignore` of `*`, so reviews never get committed. */
export async function ensurePrbuddyDir(root: string): Promise<void> {
  const ignore = Bun.file(join(prbuddyDir(root), '.gitignore'));
  if (!(await ignore.exists())) await Bun.write(ignore, '*\n');
}

/** Write to a temp file, then rename: readers never see half a file. */
export async function writeAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  await Bun.write(tmp, data);
  await rename(tmp, path);
}

export const writeJson = (path: string, value: unknown) => writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

export async function readJson<S extends z.ZodType>(
  path: string,
  schema: S,
  fallback: z.input<S>,
): Promise<z.output<S>> {
  const file = Bun.file(path);
  return schema.parse((await file.exists()) ? await file.json() : fallback);
}

export async function readText(path: string): Promise<string | null> {
  const file = Bun.file(path);
  return (await file.exists()) ? file.text() : null;
}

/** One lock per review: `prbuddy web` and a CLI may write at the same time. */
export async function withLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true });
  const release = await lockfile.lock(dir, {
    realpath: false,
    stale: 10_000,
    retries: { retries: 50, minTimeout: 20, maxTimeout: 200 },
  });
  try {
    return await fn();
  } finally {
    await release();
  }
}

export async function loadMeta(root: string, id: string): Promise<Meta> {
  const text = await readText(join(reviewDir(root, id), 'meta.json'));
  if (text === null) {
    throw new PrbuddyError(
      'not_found',
      `no review ${id} yet: generate one with the prbuddy skill or \`prbuddy generate\``,
    );
  }
  return metaSchema.parse(JSON.parse(text));
}

export const loadComments = (root: string, id: string) =>
  readJson(join(reviewDir(root, id), 'comments.json'), z.array(commentSchema), []);

export const saveComments = (root: string, id: string, comments: Comment[]) =>
  writeJson(join(reviewDir(root, id), 'comments.json'), comments);

export const loadProgress = (root: string, id: string) =>
  readJson(join(reviewDir(root, id), 'progress.json'), progressSchema, {});

export async function listReviewIds(root: string): Promise<string[]> {
  try {
    const ids = (await readdir(join(prbuddyDir(root), 'reviews'))).filter((id) => REVIEW_ID.test(id));
    // A folder holding only a draft is not a saved review yet.
    const saved = await Promise.all(ids.map((id) => Bun.file(join(reviewDir(root, id), 'meta.json')).exists()));
    return ids.filter((_, i) => saved[i]);
  } catch {
    return [];
  }
}

export async function clearDraft(root: string, id: string): Promise<void> {
  await rm(draftDir(root, id), { recursive: true, force: true });
  await rm(pinnedPath(root, id), { force: true });
}

export const newId = () => crypto.randomUUID().slice(0, 8);
