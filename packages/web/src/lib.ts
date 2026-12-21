import type { Result } from '~/api';

export type ReviewData = Result<'review'>;
export type ReviewFile = ReviewData['files'][number];
export type Comment = ReviewData['comments'][number];
type Hunk = ReviewFile['hunks'][number];

const LANGS: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  scala: 'scala',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  css: 'css',
  scss: 'scss',
  html: 'xml',
  xml: 'xml',
  vue: 'xml',
  json: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  md: 'markdown',
  sql: 'sql',
  lua: 'lua',
};

export const langOf = (path: string) => LANGS[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext';

/** Unified-diff text for one file (optionally only the hunks' lines near [start, end]), for @git-diff-view. */
export function patchOf(file: ReviewFile, range?: { start: number; end: number; side: 'new' | 'old' }): string {
  const header = `--- a/${file.oldPath ?? file.path}\n+++ b/${file.path}\n`;
  const hunks = file.hunks
    .map((h) => (range ? sliceHunk(h, range) : h))
    .filter((h): h is Hunk => h !== null && h.lines.length > 0);
  return (
    header +
    hunks
      .map((h) => {
        const body = h.lines.map((l) => (l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ') + l.text).join('\n');
        return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${body}`;
      })
      .join('\n')
  );
}

/** The lines of a hunk within 3 lines of a range, with a recomputed header. */
function sliceHunk(h: Hunk, r: { start: number; end: number; side: 'new' | 'old' }): Hunk | null {
  const from = r.start - 3;
  const to = r.end + 3;
  const near = (n: number | undefined) => n !== undefined && n >= from && n <= to;
  const keep = h.lines.filter((l, i) => {
    if (near(r.side === 'new' ? l.new : l.old)) return true;
    // Removed lines sit between new-side numbers: keep them when their neighbours are kept.
    if (r.side === 'new' && l.type === 'del') {
      const next = h.lines.slice(i).find((x) => x.new !== undefined);
      return near(next?.new ?? h.newStart + h.newLines - 1);
    }
    return false;
  });
  const first = keep[0];
  if (!first) return null;
  const oldStart = keep.find((l) => l.old !== undefined)?.old ?? h.oldStart;
  const newStart = keep.find((l) => l.new !== undefined)?.new ?? h.newStart;
  return {
    ...h,
    oldStart,
    newStart,
    oldLines: keep.filter((l) => l.type !== 'add').length,
    newLines: keep.filter((l) => l.type !== 'del').length,
    lines: keep,
  };
}

const REF_RE = /^([^\s:`]+):(\d+)(?:-(\d+))?$/;

export function parseRef(text: string): { path: string; line: number; end?: number } | null {
  const m = REF_RE.exec(text.trim());
  if (!m?.[1]) return null;
  return { path: m[1], line: Number(m[2]), ...(m[3] ? { end: Number(m[3]) } : {}) };
}

/** First word of the brief's `## Risk` section. */
export function riskOf(brief: string): 'low' | 'medium' | 'high' | null {
  const m = /^##\s+Risk\s*\n+\s*(low|medium|high)/im.exec(brief);
  return (m?.[1]?.toLowerCase() as 'low' | 'medium' | 'high' | undefined) ?? null;
}

export const shortSha = (sha: string) => sha.slice(0, 7);

/**
 * Rough time to review changed lines with care: about 300 an hour. SmartBear's study of 2,500 reviews at Cisco
 * found the best defect detection below ~300 lines an hour, and a drop after 60–90 minutes of reviewing.
 */
export function reviewTime(lines: number): string {
  const minutes = Math.max(5, Math.round(((lines / 300) * 60) / 5) * 5);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 30) / 2} h`;
}

/** Line comments grouped for a diff: `${side}:${line}` → thread roots (with replies). */
export function threadsByLine(comments: Comment[], path: string): Map<string, Comment[]> {
  const out = new Map<string, Comment[]>();
  for (const c of comments) {
    if (c.path !== path || c.replyTo || !c.line || c.status === 'dismissed') continue;
    const key = `${c.side ?? 'new'}:${c.endLine ?? c.line}`;
    out.set(key, [...(out.get(key) ?? []), c]);
  }
  return out;
}

export const repliesTo = (comments: Comment[], id: string) => comments.filter((c) => c.replyTo === id);

/**
 * Keeps a drag selection inside the hunk it started in (the start is where the drag began): GitHub and
 * `comment add` reject a range that spans the gap between two hunks.
 */
export function scopeToHunk<R extends { side: 'new' | 'old'; startLineNumber: number; endLineNumber: number }>(
  file: ReviewFile,
  r: R,
): R {
  for (const h of file.hunks) {
    const from = r.side === 'new' ? h.newStart : h.oldStart;
    const last = from + (r.side === 'new' ? h.newLines : h.oldLines) - 1;
    if (r.startLineNumber >= from && r.startLineNumber <= last) {
      return { ...r, endLineNumber: Math.min(last, Math.max(from, r.endLineNumber)) };
    }
  }
  return r;
}
