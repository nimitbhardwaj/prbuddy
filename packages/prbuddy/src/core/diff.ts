export type Side = 'new' | 'old';
type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  /** Old-file line number (del, ctx). */
  old?: number;
  /** New-file line number (add, ctx). */
  new?: number;
  text: string;
}

interface Hunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: Hunk[];
}

function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  try {
    return JSON.parse(path) as string;
  } catch {
    return path.slice(1, -1);
  }
}

function stripPrefix(raw: string): string | null {
  const path = unquote(raw.trim());
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

function parseHunkHeader(line: string): Hunk | null {
  const m = HUNK_RE.exec(line);
  if (!m) return null;
  return {
    header: line,
    oldStart: Number(m[1]),
    oldLines: m[2] === undefined ? 1 : Number(m[2]),
    newStart: Number(m[3]),
    newLines: m[4] === undefined ? 1 : Number(m[4]),
    lines: [],
  };
}

/** Applies one file-header line (the part of a file diff before its first hunk). */
function applyHeader(file: DiffFile, line: string): void {
  if (line.startsWith('new file mode')) file.status = 'added';
  else if (line.startsWith('deleted file mode')) file.status = 'deleted';
  else if (line.startsWith('rename from ')) {
    file.oldPath = unquote(line.slice(12));
    file.status = 'renamed';
  } else if (line.startsWith('rename to ')) file.path = unquote(line.slice(10));
  else if (line.startsWith('Binary files ')) file.binary = true;
  else if (line.startsWith('--- ')) {
    const p = stripPrefix(line.slice(4));
    if (p && file.status !== 'renamed') file.oldPath = p;
  } else if (line.startsWith('+++ ')) {
    const p = stripPrefix(line.slice(4));
    if (p) file.path = p;
  }
}

function newFile(header: string): DiffFile {
  // `diff --git a/x b/x`: good enough until `+++`/`rename to` give the exact path.
  const m = /^diff --git (?:"?a\/)(.*?)"? (?:"?b\/)(.*?)"?$/.exec(header);
  const path = m?.[2] ?? '';
  return { path, oldPath: m?.[1] ?? path, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] };
}

function hunkLine(line: string, oldNo: number, newNo: number): DiffLine | null {
  const text = line.slice(1);
  if (line[0] === '+') return { type: 'add', new: newNo, text };
  if (line[0] === '-') return { type: 'del', old: oldNo, text };
  if (line[0] === ' ' || line === '') return { type: 'ctx', old: oldNo, new: newNo, text };
  return null; // "\ No newline at end of file"
}

interface ParseState {
  files: DiffFile[];
  file: DiffFile | null;
  hunk: Hunk | null;
  oldNo: number;
  newNo: number;
  /** Lines left in the current hunk (old + new; context counts twice). */
  remaining: number;
}

function addHunkLine(st: ParseState, hunk: Hunk, file: DiffFile, line: string): void {
  const l = hunkLine(line, st.oldNo, st.newNo);
  if (!l) return;
  hunk.lines.push(l);
  if (l.type === 'add') file.additions++;
  else st.oldNo++;
  if (l.type === 'del') file.deletions++;
  else st.newNo++;
  st.remaining -= l.type === 'ctx' ? 2 : 1;
}

function parseLine(st: ParseState, line: string): void {
  if (st.remaining > 0 && st.hunk && st.file) {
    addHunkLine(st, st.hunk, st.file, line);
    return;
  }
  if (line.startsWith('diff --git ')) {
    st.file = newFile(line);
    st.files.push(st.file);
    st.hunk = null;
    return;
  }
  if (!st.file || line.startsWith('\\')) return;
  const hunk = parseHunkHeader(line);
  if (!hunk) {
    applyHeader(st.file, line);
    return;
  }
  st.hunk = hunk;
  st.file.hunks.push(hunk);
  st.oldNo = hunk.oldStart;
  st.newNo = hunk.newStart;
  st.remaining = hunk.oldLines + hunk.newLines;
}

/** Parses `git diff` output into files and hunks with line numbers on both sides. */
export function parseDiff(patch: string): DiffFile[] {
  const st: ParseState = { files: [], file: null, hunk: null, oldNo: 0, newNo: 0, remaining: 0 };
  for (const line of patch.split('\n')) parseLine(st, line);
  for (const f of st.files) if (f.oldPath === f.path) delete f.oldPath;
  return st.files;
}

/** Line numbers that appear in the diff on a side (changed and context lines): where comments may go. */
export function diffLines(file: DiffFile, side: Side): Set<number> {
  const out = new Set<number>();
  for (const h of file.hunks) {
    for (const l of h.lines) {
      const n = side === 'new' ? l.new : l.old;
      if (n !== undefined) out.add(n);
    }
  }
  return out;
}

/** Does [start, end] touch a hunk on that side? */
export function overlapsHunk(file: DiffFile, side: Side, start: number, end: number): boolean {
  return file.hunks.some((h) => {
    const from = side === 'new' ? h.newStart : h.oldStart;
    const count = side === 'new' ? h.newLines : h.oldLines;
    return count > 0 && start <= from + count - 1 && end >= from;
  });
}

/** The diff as text with line numbers, for agents: new-file numbers, `[n]` = old-file number of a removed line. */
export function numberedDiff(file: DiffFile): string {
  const out: string[] = [];
  for (const h of file.hunks) {
    out.push(h.header);
    for (const l of h.lines) {
      const no = l.type === 'del' ? `[${l.old}]` : String(l.new);
      const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      out.push(`${no.padStart(6)} ${sign} ${l.text}`);
    }
  }
  return out.join('\n');
}

/**
 * Where line `n` of a file's old version is in its new version, given that file's diff, or null when the line
 * itself was changed or removed. Moves comments along when new commits land above them.
 */
export function remapLine(file: DiffFile, n: number): number | null {
  let shift = 0;
  for (const h of file.hunks) {
    const last = h.oldStart + h.oldLines - 1;
    if (h.oldLines > 0 && n >= h.oldStart && n <= last) return null;
    // A pure insertion (`-5,0`) goes after old line 5.
    if (h.oldLines === 0 ? h.oldStart < n : last < n) shift += h.newLines - h.oldLines;
  }
  return n + shift;
}
