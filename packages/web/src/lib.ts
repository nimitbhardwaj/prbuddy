import { hunksOf, type Range } from '@/core/present';
import type { Result } from '~/api';

export { langOf, reviewTime, riskOf, scopeToHunk, threadsByLine } from '@/core/present';

export type ReviewData = Result<'review'>;
export type ReviewFile = ReviewData['files'][number];
export type Comment = ReviewData['comments'][number];

/** Unified-diff text for one file (optionally only the hunks' lines near [start, end]), for @git-diff-view. */
export function patchOf(file: ReviewFile, range?: Range): string {
  const header = `--- a/${file.oldPath ?? file.path}\n+++ b/${file.path}\n`;
  return (
    header +
    hunksOf(file, range)
      .filter((h) => h.lines.length > 0)
      .map((h) => {
        const body = h.lines.map((l) => (l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ') + l.text).join('\n');
        return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${body}`;
      })
      .join('\n')
  );
}

const REF_RE = /^([^\s:`]+):(\d+)(?:-(\d+))?$/;

export function parseRef(text: string): { path: string; line: number; end?: number } | null {
  const m = REF_RE.exec(text.trim());
  if (!m?.[1]) return null;
  return { path: m[1], line: Number(m[2]), ...(m[3] ? { end: Number(m[3]) } : {}) };
}

export const shortSha = (sha: string) => sha.slice(0, 7);

export const repliesTo = (comments: Comment[], id: string) => comments.filter((c) => c.replyTo === id);
