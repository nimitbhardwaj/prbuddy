import type { DiffFile } from '@/core/diff';
import type { Comment } from '@/core/store';

/** Presentation helpers shared by the web UI and the TUI. */

type Hunk = DiffFile['hunks'][number];
export type Range = { start: number; end: number; side: 'new' | 'old' };

/** First word of the brief's `## Risk` section. */
export function riskOf(brief: string): 'low' | 'medium' | 'high' | null {
  const m = /^##\s+Risk\s*\n+\s*(low|medium|high)/im.exec(brief);
  return (m?.[1]?.toLowerCase() as 'low' | 'medium' | 'high' | undefined) ?? null;
}

/**
 * Rough time to review changed lines with care: about 300 an hour. SmartBear's study of 2,500 reviews at Cisco
 * found the best defect detection below ~300 lines an hour, and a drop after 60–90 minutes of reviewing.
 */
export function reviewTime(lines: number): string {
  const minutes = Math.max(5, Math.round(((lines / 300) * 60) / 5) * 5);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 30) / 2} h`;
}

/** The lines of a hunk within 3 lines of a range, with a recomputed header; null if none are near. */
function sliceHunk(h: Hunk, r: Range): Hunk | null {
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
  if (keep.length === 0) return null;
  return {
    ...h,
    oldStart: keep.find((l) => l.old !== undefined)?.old ?? h.oldStart,
    newStart: keep.find((l) => l.new !== undefined)?.new ?? h.newStart,
    oldLines: keep.filter((l) => l.type !== 'add').length,
    newLines: keep.filter((l) => l.type !== 'del').length,
    lines: keep,
  };
}

/** A file's hunks, cut down to the lines near a range when one is given. */
export const hunksOf = (file: DiffFile, range?: Range): Hunk[] =>
  range ? file.hunks.map((h) => sliceHunk(h, range)).filter((h): h is Hunk => h !== null) : file.hunks;

/**
 * Keeps a selection inside the hunk it started in (the start is where it began): GitHub and `comment add`
 * reject a range that spans the gap between two hunks.
 */
export function scopeToHunk<R extends { side: 'new' | 'old'; startLineNumber: number; endLineNumber: number }>(
  file: DiffFile,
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

/** Thread roots per `${side}:${line}`, on the line a comment ends on (where GitHub shows a range). */
export function threadsByLine<C extends Pick<Comment, 'path' | 'replyTo' | 'line' | 'endLine' | 'side' | 'status'>>(
  comments: C[],
  path: string,
): Map<string, C[]> {
  const out = new Map<string, C[]>();
  for (const c of comments) {
    if (c.path !== path || c.replyTo || !c.line || c.status === 'dismissed') continue;
    const key = `${c.side ?? 'new'}:${c.endLine ?? c.line}`;
    out.set(key, [...(out.get(key) ?? []), c]);
  }
  return out;
}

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

/** The highlight.js language of a file, by its extension. */
export const langOf = (path: string) => LANGS[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext';
