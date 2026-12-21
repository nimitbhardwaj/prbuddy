import type { Code, Heading, InlineCode, Nodes, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { z } from 'zod';
import { type DiffFile, diffLines, overlapsHunk, type Side } from '@/core/diff';

/** A problem with a draft file, printed as `file:line: message` so the agent can fix it. */
export interface Problem {
  file: string;
  line: number;
  message: string;
}

export const formatProblems = (problems: Problem[]) => problems.map((p) => `${p.file}:${p.line}: ${p.message}`);

interface OutlineItem {
  id: string;
  depth: 2 | 3 | 4;
  text: string;
  /** Source line, so a renderer can match its headings to these ids. */
  line: number;
  stops: string[];
}

interface Stop {
  /** `path:start-end` */
  id: string;
  path: string;
  start: number;
  end: number;
  caption: string;
  line: number;
  heading?: string;
}

export interface Walkthrough {
  title: string;
  outline: OutlineItem[];
  stops: Stop[];
  notCovered: string[];
}

/** What validation needs to know about the change. */
export interface ChangeIndex {
  files: Map<string, DiffFile & { skipped?: string }>;
  /** Every path at the head commit, for refs to unchanged files. */
  headPaths: Set<string>;
}

const REF = /^([^\s:`]+):(\d+)(?:-(\d+))?$/;

export function parseRef(text: string): { path: string; start: number; end: number } | null {
  const m = REF.exec(text.trim());
  if (!m?.[1]) return null;
  const start = Number(m[2]);
  return { path: m[1], start, end: m[3] ? Number(m[3]) : start };
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

function textOf(node: Nodes): string {
  if ('value' in node) return node.value;
  if ('children' in node) return node.children.map((c) => textOf(c as Nodes)).join('');
  return '';
}

function walk(node: Nodes, visit: (n: Nodes) => void): void {
  visit(node);
  if ('children' in node) for (const c of node.children) walk(c as Nodes, visit);
}

const lineOf = (n: Nodes) => n.position?.start.line ?? 1;

/** Inline `path:line` refs: the path must exist at the head commit. */
function checkInlineRefs(file: string, tree: Root, index: ChangeIndex): Problem[] {
  const problems: Problem[] = [];
  walk(tree, (n) => {
    if (n.type !== 'inlineCode') return;
    const ref = parseRef((n as InlineCode).value);
    if (ref && !index.headPaths.has(ref.path) && !index.files.has(ref.path)) {
      problems.push({ file, line: lineOf(n), message: `\`${ref.path}\` doesn't exist at the reviewed commit` });
    }
  });
  return problems;
}

function uniqueId(text: string, used: Map<string, number>): string {
  const base = slugify(text);
  const n = (used.get(base) ?? 0) + 1;
  used.set(base, n);
  return n === 1 ? base : `${base}-${n}`;
}

/** Paths named in the `## Not covered` chapter: every backticked path in its bullets, so files can be grouped by reason. */
function notCoveredPaths(tree: Root): { paths: string[]; line: number } {
  let inside = false;
  let line = 1;
  const paths: string[] = [];
  for (const node of tree.children) {
    if (node.type === 'heading' && node.depth === 2) {
      inside = textOf(node).trim().toLowerCase() === 'not covered';
      if (inside) line = lineOf(node);
    }
    if (!inside || node.type !== 'list') continue;
    walk(node, (n) => {
      if (n.type === 'inlineCode') paths.push((n as InlineCode).value.replace(/:\d+(-\d+)?$/, ''));
    });
  }
  return { paths, line };
}

/** Paths of inline `path:line` refs anywhere in the text. */
function refPaths(tree: Root): string[] {
  const paths: string[] = [];
  walk(tree, (n) => {
    const ref = n.type === 'inlineCode' ? parseRef((n as InlineCode).value) : null;
    if (ref) paths.push(ref.path);
  });
  return paths;
}

function parseStop(node: Code, heading: string | undefined): Stop | { error: string } {
  const ref = parseRef(node.meta ?? '');
  if (!ref) return { error: '```show needs `path:start-end`, e.g. ```show src/a.ts:10-24' };
  if (ref.end < ref.start) return { error: `range ${ref.start}-${ref.end} runs backwards` };
  const caption = node.value.trim().split('\n')[0] ?? '';
  return { id: `${ref.path}:${ref.start}-${ref.end}`, ...ref, caption, line: lineOf(node), heading };
}

function addStop(node: Code, current: OutlineItem | undefined, stops: Stop[], problems: Problem[]): void {
  const file = 'walkthrough.md';
  const stop = parseStop(node, current?.id);
  if ('error' in stop) problems.push({ file, line: lineOf(node), message: stop.error });
  else if (stops.some((s) => s.id === stop.id))
    problems.push({ file, line: stop.line, message: `${stop.id} is shown twice` });
  else {
    stops.push(stop);
    current?.stops.push(stop.id);
  }
}

/** Parses the heading tree and `show` stops. Problems cover structure only; see validateWalkthrough. */
export function parseWalkthrough(markdown: string): { walkthrough: Walkthrough; problems: Problem[]; tree: Root } {
  const file = 'walkthrough.md';
  const tree = fromMarkdown(markdown);
  const problems: Problem[] = [];
  const outline: OutlineItem[] = [];
  const stops: Stop[] = [];
  const used = new Map<string, number>();
  let title = '';
  walk(tree, (n) => {
    if (n.type === 'heading') {
      const h = n as Heading;
      const text = textOf(h).trim();
      if (h.depth === 1 && !title) title = text;
      else if (h.depth > 4)
        problems.push({ file, line: lineOf(h), message: 'headings deeper than #### are not allowed' });
      else if (h.depth >= 2)
        outline.push({ id: uniqueId(text, used), depth: h.depth as 2 | 3 | 4, text, line: lineOf(h), stops: [] });
    }
    if (n.type === 'code' && (n as Code).lang === 'show') addStop(n as Code, outline.at(-1), stops, problems);
  });
  if (!title) problems.push({ file, line: 1, message: 'start with a `# Title`' });
  return { walkthrough: { title, outline, stops, notCovered: notCoveredPaths(tree).paths }, problems, tree };
}

/** A stop longer than this is split, so each one shows a single idea and is easy to comment on. */
const MAX_STOP_LINES = 60;
/** Chapters that may be text only. */
const TEXT_ONLY = new Set(['overview', 'not covered', 'questions for the author']);
/** Blocks that count as explaining the stop after them. */
const PROSE = new Set(['paragraph', 'list', 'blockquote', 'table']);

/**
 * Keeps the walkthrough a story with code as evidence: every stop is introduced by text, stops stay short,
 * and every chapter shows some code.
 */
function checkReadability(walkthrough: Walkthrough, tree: Root): Problem[] {
  const file = 'walkthrough.md';
  const problems: Problem[] = [];
  for (const stop of walkthrough.stops) {
    const lines = stop.end - stop.start + 1;
    if (lines > MAX_STOP_LINES) {
      problems.push({
        file,
        line: stop.line,
        message: `${stop.id} is ${lines} lines; show the lines that matter (at most ${MAX_STOP_LINES}), one idea per stop`,
      });
    }
  }
  // A stop right after a heading or another stop has nothing explaining it.
  let explained = false;
  for (const node of tree.children) {
    if (node.type === 'heading') explained = false;
    else if (node.type === 'code' && node.lang === 'show') {
      if (!explained) {
        problems.push({
          file,
          line: lineOf(node),
          message: `explain ${node.meta ?? 'this stop'} before showing it: what it does, why, and what to check`,
        });
      }
      explained = false;
    } else if (PROSE.has(node.type)) explained = true;
  }
  walkthrough.outline.forEach((item, i) => {
    if (item.depth !== 2 || TEXT_ONLY.has(item.text.toLowerCase())) return;
    const next = walkthrough.outline.findIndex((x, j) => j > i && x.depth === 2);
    const chapter = walkthrough.outline.slice(i, next === -1 ? undefined : next);
    if (chapter.every((x) => x.stops.length === 0)) {
      problems.push({
        file,
        line: item.line,
        message: `"${item.text}" shows no code; add a show block with its key lines, or merge it into another chapter`,
      });
    }
  });
  return problems;
}

/** Files a reviewer can skim: tests, docs, config, styles and assets. Only these may go under `## Not covered`. */
const SKIMMABLE = [
  /(^|\/)(__tests__|__mocks__|tests?|fixtures?|docs)\//,
  /\.(test|spec)\.[^/]+$/,
  /(^|\/)(testing|test-data|test-utils)\.[^/]+$/,
  /\.(md|mdx|txt|rst|json|jsonc|ya?ml|toml|ini|lock|css|scss|sass|less|svg|png|jpe?g|gif|ico|webp)$/,
  /\.config\.[^/]+$/,
  /(^|\/)(tsconfig[^/]*|\.[^/]+)$/,
];
const skimmable = (path: string) => SKIMMABLE.some((re) => re.test(path));
/** A change this small may go under `## Not covered` whatever the file. */
const TINY_CHANGE = 15;
/** At least one stop per this many changed lines of code, so a big change can't pass with a few excerpts. */
const LINES_PER_STOP = 200;

/**
 * Real code may not be waved through: a code file with more than a tiny change needs a stop or an inline ref,
 * and the walkthrough needs stops in proportion to the code it covers.
 */
function checkDepth(walkthrough: Walkthrough, index: ChangeIndex, notCoveredLine: number): Problem[] {
  const file = 'walkthrough.md';
  const problems: Problem[] = [];
  const shown = new Set(walkthrough.stops.map((s) => s.path));
  let codeLines = 0;
  for (const [path, f] of index.files) {
    if (f.skipped || skimmable(path)) continue;
    const lines = f.additions + f.deletions;
    codeLines += lines;
    if (!shown.has(path) && walkthrough.notCovered.includes(path) && lines > TINY_CHANGE) {
      problems.push({
        file,
        line: notCoveredLine,
        message: `${path} has ${lines} changed lines of code; show its key lines in a stop or link them (\`path:line\`). Not covered is for tests, docs, config, styles and tiny changes`,
      });
    }
  }
  const needed = Math.ceil(codeLines / LINES_PER_STOP);
  if (walkthrough.stops.length < needed) {
    problems.push({
      file,
      line: 1,
      message: `${codeLines} changed lines of code need at least ${needed} stops (one per ~${LINES_PER_STOP} lines); this has ${walkthrough.stops.length}. Show the key parts of the files you only linked or left out`,
    });
  }
  return problems;
}

/** Full check against the change (spec 4.4). */
export function validateWalkthrough(
  markdown: string,
  index: ChangeIndex,
): { walkthrough: Walkthrough; problems: Problem[] } {
  const file = 'walkthrough.md';
  const { walkthrough, problems, tree } = parseWalkthrough(markdown);
  for (const stop of walkthrough.stops) {
    const f = index.files.get(stop.path);
    const side: Side = f?.status === 'deleted' ? 'old' : 'new';
    if (!f) problems.push({ file, line: stop.line, message: `${stop.path} is not changed in this diff` });
    else if (f.skipped)
      problems.push({ file, line: stop.line, message: `${stop.path} is skipped (${f.skipped}); don't show it` });
    else if (!overlapsHunk(f, side, stop.start, stop.end)) {
      problems.push({ file, line: stop.line, message: `${stop.id} doesn't overlap a changed hunk` });
    }
  }
  problems.push(...checkInlineRefs(file, tree, index));
  problems.push(...checkReadability(walkthrough, tree));
  const covered = new Set([...walkthrough.stops.map((s) => s.path), ...walkthrough.notCovered, ...refPaths(tree)]);
  const { line } = notCoveredPaths(tree);
  problems.push(...checkDepth(walkthrough, index, line));
  for (const [path, f] of index.files) {
    if (!f.skipped && !covered.has(path)) {
      problems.push({
        file,
        line,
        message: `${path} is changed but not shown, linked (\`path:line\`) or listed under ## Not covered`,
      });
    }
  }
  return { walkthrough, problems };
}

const BRIEF_SECTIONS = ['why', 'what changed', 'where to look', 'risk'];

export function validateBrief(markdown: string, index: ChangeIndex): Problem[] {
  const file = 'brief.md';
  const tree = fromMarkdown(markdown);
  const problems: Problem[] = [];
  const sections = new Map<string, number>();
  tree.children.forEach((n, i) => {
    if (n.type === 'heading' && n.depth === 2) sections.set(textOf(n).trim().toLowerCase(), i);
  });
  for (const name of BRIEF_SECTIONS) {
    if (!sections.has(name))
      problems.push({ file, line: 1, message: `missing section \`## ${name.replace(/^./, (c) => c.toUpperCase())}\`` });
  }
  const riskAt = sections.get('risk');
  const riskText = riskAt === undefined ? '' : textOf(tree.children[riskAt + 1] ?? tree).trim();
  if (riskAt !== undefined && !/^(low|medium|high)\b/i.test(riskText)) {
    problems.push({
      file,
      line: lineOf(tree.children[riskAt] ?? tree),
      message: 'Risk must start with low, medium or high',
    });
  }
  problems.push(...checkInlineRefs(file, tree, index));
  return problems;
}

const suggestionSchema = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  endLine: z.number().int().positive().optional(),
  side: z.enum(['new', 'old']).default('new'),
  kind: z.enum(['bug', 'risk', 'question', 'nit']),
  body: z.string().min(1),
  why: z.string().min(1),
  confidence: z.enum(['high', 'medium', 'low']),
  fix: z.string().optional(),
});
export type Suggestion = z.output<typeof suggestionSchema>;

/** Is a comment range on lines that appear in the diff? Returns a reason if not. */
export function checkCommentRange(
  f: (DiffFile & { skipped?: string }) | undefined,
  path: string,
  side: Side,
  line: number,
  endLine?: number,
): string | null {
  if (!f) return `${path} is not changed in this diff`;
  if (endLine !== undefined && endLine < line) return `${path}: endLine ${endLine} is before line ${line}`;
  const lines = diffLines(f, side);
  for (let n = line; n <= (endLine ?? line); n++) {
    if (!lines.has(n)) return `${path}:${n} (${side}) is not in the diff`;
  }
  return null;
}

export function validateSuggestions(
  json: string,
  index: ChangeIndex,
): { suggestions: Suggestion[]; problems: Problem[] } {
  const file = 'suggestions.json';
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    return { suggestions: [], problems: [{ file, line: 1, message: `not valid JSON: ${(err as Error).message}` }] };
  }
  const parsed = z.array(suggestionSchema).max(20, 'at most ~15 suggestions').safeParse(raw);
  if (!parsed.success)
    return { suggestions: [], problems: [{ file, line: 1, message: z.prettifyError(parsed.error) }] };
  const problems: Problem[] = [];
  parsed.data.forEach((s, i) => {
    const f = index.files.get(s.path);
    const reason = f?.skipped
      ? `${s.path} is skipped (${f.skipped})`
      : s.fix !== undefined && s.side === 'old'
        ? 'a fix replaces new-side lines; drop it or comment on the new side'
        : checkCommentRange(f, s.path, s.side, s.line, s.endLine);
    if (reason) problems.push({ file, line: 1, message: `suggestion ${i + 1}: ${reason}` });
  });
  return { suggestions: parsed.data, problems };
}
