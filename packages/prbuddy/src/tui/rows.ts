import type { Blockquote, Code, Heading, List, Nodes, Root, Table } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { DiffFile, Side } from '@/core/diff';
import { hunksOf, type Range, threadsByLine } from '@/core/present';
import type { Comment } from '@/core/store';
import { highlight, type Token, tokensOf } from '@/tui/highlight';
import type { Theme } from '@/tui/theme';

/** One styled run of text. */
export interface Seg {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  underline?: boolean;
  strike?: boolean;
}

/** What a row is about, so keys act on it: comment on a line, open a stop, jump to a heading. */
type RowRef =
  | { kind: 'line'; path: string; line: number; side: Side }
  | { kind: 'file'; path: string }
  | { kind: 'stop'; id: string; path: string; start: number; end: number }
  | { kind: 'heading'; text: string; depth: number }
  /** Ask panel: a starter question, or a code reference to open. */
  | { kind: 'option' | 'open'; index: number }
  | { kind: 'comment'; id: string; path?: string; line?: number };

/** One terminal line. Every screen is a list of these, drawn by the pager. */
export interface Row {
  segs: Seg[];
  bg?: string;
  ref?: RowRef;
  /** Space between blocks. */
  gap?: boolean;
}

const plain = (text: string, style: Omit<Seg, 'text'> = {}): Row => ({ segs: [{ text, ...style }] });
export const blank = (): Row => ({ segs: [] });

const graphemes = new Intl.Segmenter();

/** Splits text at `cols` terminal columns (CJK and emoji take two). The first part is never empty, so loops end. */
export function cut(text: string, cols: number): [string, string] {
  if (Bun.stringWidth(text) <= cols) return [text, ''];
  if (/^[\x20-\x7e]*$/.test(text)) return [text.slice(0, Math.max(1, cols)), text.slice(Math.max(1, cols))];
  let at = 0;
  let used = 0;
  for (const { segment } of graphemes.segment(text)) {
    used += Bun.stringWidth(segment);
    if (used > cols && at > 0) break;
    at += segment.length;
  }
  return [text.slice(0, at), text.slice(at)];
}

export const widthOf = (segs: Seg[]) => segs.reduce((n, s) => n + Bun.stringWidth(s.text), 0);

/** `left` … `right` on one line: the left side gives way when there isn't room for both. */
export function spread(left: Seg[], right: Seg[], width: number): Seg[] {
  let room = Math.max(0, width - widthOf(right) - (right.length ? 1 : 0));
  const out: Seg[] = [];
  for (const s of left) {
    if (room <= 0) break;
    const [head, tail] = cut(s.text, room);
    out.push({ ...s, text: tail ? `${cut(head, room - 1)[0]}…` : head });
    room = tail ? 0 : room - Bun.stringWidth(head);
  }
  return [...out, { text: ' '.repeat(Math.max(0, width - widthOf(out) - widthOf(right))) }, ...right];
}

/** A small filled tag, such as BUG or READY. */
export const tag = (text: string, fg: string, bg: string): Seg => ({ text: ` ${text} `, fg, bg, bold: true });

/** A progress bar. */
export function bar(done: number, total: number, width: number, t: Theme): Seg[] {
  const n = total === 0 ? 0 : Math.round((Math.min(done, total) / total) * width);
  return [
    { text: '━'.repeat(n), fg: done >= total ? t.add : t.accent },
    { text: '━'.repeat(width - n), fg: t.line },
  ];
}

/** Five squares, green for added and red for removed, as on GitHub. */
export function diffSquares(add: number, del: number, t: Theme): Seg[] {
  const total = add + del;
  const green = total === 0 ? 0 : Math.min(del ? 4 : 5, Math.max(add ? 1 : 0, Math.round((add / total) * 5)));
  return [
    { text: '■'.repeat(green), fg: t.add },
    { text: '■'.repeat(total === 0 ? 0 : 5 - green), fg: t.del },
    { text: '■'.repeat(total === 0 ? 5 : 0), fg: t.line },
  ];
}

/** `src/auth/` faint, `verify.ts` bold: the name is what you look for. */
export function pathSegs(path: string, t: Theme): Seg[] {
  const at = path.lastIndexOf('/') + 1;
  return [
    { text: path.slice(0, at), fg: t.muted },
    { text: path.slice(at), bold: true },
  ];
}

/** Builds wrapped lines one word at a time. */
class Wrapper {
  lines: Seg[][] = [[]];
  private col = 0;
  /** Right after a line break, spaces are dropped: the next line starts with a word. */
  private fresh = false;
  constructor(
    private readonly width: number,
    private readonly indent: string,
    private readonly indentFg?: string,
  ) {}

  add(seg: Seg, word: string): void {
    if (word.includes('\n')) {
      this.break();
      return;
    }
    if (/^\s+$/.test(word)) {
      if (!this.fresh && this.col + word.length <= this.width) this.push(seg, word);
      return;
    }
    let rest = word;
    while (rest) {
      if (this.col + Bun.stringWidth(rest) > this.width && this.col > this.indent.length) this.break();
      const [head, tail] = cut(rest, this.width - this.col);
      this.push(seg, head);
      this.fresh = false;
      rest = tail;
    }
  }

  private push(seg: Seg, text: string): void {
    const line = this.lines.at(-1) as Seg[];
    const prev = line.at(-1);
    if (prev && sameStyle(prev, seg)) prev.text += text;
    else line.push({ ...seg, text });
    this.col += Bun.stringWidth(text);
  }

  private break(): void {
    const last = this.lines.at(-1)?.at(-1);
    if (last) last.text = last.text.trimEnd();
    this.lines.push(this.indent ? [{ text: this.indent, fg: this.indentFg }] : []);
    this.col = this.indent.length;
    this.fresh = true;
  }
}

/** Splits styled runs into rows of at most `width` columns, breaking at spaces where it can. */
export function wrap(segs: Seg[], width: number, indent = '', indentFg?: string): Seg[][] {
  const out = new Wrapper(Math.max(indent.length + 1, width), indent, indentFg);
  for (const seg of segs) for (const word of seg.text.split(/(\s+)/)) if (word) out.add(seg, word);
  return out.lines;
}

const sameStyle = (a: Seg, b: Seg) =>
  a.fg === b.fg &&
  a.bg === b.bg &&
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.dim === b.dim &&
  a.strike === b.strike &&
  a.underline === b.underline;

function inline(node: Nodes, t: Theme, style: Omit<Seg, 'text'> = {}): Seg[] {
  const inside = (more: Omit<Seg, 'text'> = {}) =>
    'children' in node ? node.children.flatMap((c) => inline(c as Nodes, t, { ...style, ...more })) : [];
  switch (node.type) {
    case 'text':
      return [{ text: node.value.replaceAll('\n', ' '), ...style }];
    case 'inlineCode':
      return [{ text: node.value, ...style, fg: t.accentFg, bg: t.accentBg }];
    case 'strong':
      return inside({ bold: true });
    case 'emphasis':
      return inside({ italic: true });
    case 'delete':
      return inside({ strike: true, fg: t.faint });
    case 'link': {
      // The address too, unless the label is exactly it: a terminal has no hover to check where a link goes.
      const label = inside({ underline: true, fg: t.accentFg });
      const shown = label.map((s) => s.text).join('');
      return shown === node.url || `mailto:${shown}` === node.url
        ? label
        : [...label, { text: ` (${node.url})`, fg: t.faint }];
    }
    case 'image':
      return [{ text: `[image: ${node.alt || node.url}]`, ...style, fg: t.faint }];
    case 'html':
      return [{ text: node.value, ...style, fg: t.muted }];
    case 'break':
      return [{ text: '\n', ...style }];
    default:
      return inside();
  }
}

export interface MarkdownOptions {
  width: number;
  theme: Theme;
  /** Rows for a ```show block (walkthrough stops); other code blocks are shown as code. */
  show?: (block: Code) => Row[];
  /** A `# Title` already on screen, left out here. */
  title?: string;
  /** Space on the left, so text doesn't touch the edge. */
  margin?: string;
}

/** Lines longer than this are hard to read, however wide the terminal is. */
const PROSE_WIDTH = 92;
const COLUMN_GAP = 3;

/** Column widths for a table: as wide as the content, then the widest give way until it fits. */
function columnWidths(cells: Seg[][][], width: number): number[] {
  const widths = (cells[0] ?? []).map((_, c) => Math.max(3, ...cells.map((r) => widthOf(r[c] ?? []))));
  const room = width - COLUMN_GAP * (widths.length - 1);
  // ponytail: a table of more columns than fit at 3 wide is clipped; show rows as lists if one turns up
  while (widths.reduce((a, b) => a + b, 0) > room && Math.max(...widths) > 3)
    widths[widths.indexOf(Math.max(...widths))] = Math.max(...widths) - 1;
  return widths;
}

/** A table: bold headings over a rule, faint lines between columns, long cells wrapped in their column. */
function tableLines(node: Table, width: number, t: Theme): Seg[][] {
  const cells = node.children.map((r, i) =>
    r.children.map((c) => inline(c, t, i === 0 ? { bold: true, fg: t.accentFg } : {})),
  );
  const widths = columnWidths(cells, width);
  const out: Seg[][] = [];
  for (const [i, row] of cells.entries()) {
    const wrapped = widths.map((w, c) => wrap(row[c] ?? [], w));
    for (let n = 0; n < Math.max(...wrapped.map((c) => c.length)); n++)
      out.push(
        widths.flatMap((w, c) => {
          const line = wrapped[c]?.[n] ?? [];
          const space = Math.max(0, w - widthOf(line));
          const before = { right: space, center: space >> 1, left: 0 }[node.align?.[c] ?? 'left'];
          return [
            { text: c ? ' │ ' : '', fg: t.line },
            { text: ' '.repeat(before) },
            ...line,
            { text: ' '.repeat(space - before) },
          ];
        }),
      );
    if (i === 0) out.push([{ text: widths.map((w) => '─'.repeat(w)).join('─┼─'), fg: t.line }]);
  }
  return out;
}

/** A fenced block: a panel with its language in the corner and the code highlighted. Long lines wrap. */
function codeLines(node: Code, width: number, t: Theme): Row[] {
  const text = expand(node.value);
  const tokens = highlight(text, node.lang ?? '');
  const label = node.lang ? `${node.lang} ` : '';
  const row = (segs: Seg[]): Row => ({ segs: spread(segs, [], width).map((s) => ({ ...s, bg: t.raised })) });
  const rows = [row([{ text: ' '.repeat(Math.max(0, width - label.length)) }, { text: label, fg: t.faint }])];
  for (const [i, line] of text.split('\n').entries()) {
    let rest = line;
    let from = 0;
    do {
      const [head, tail] = cut(rest, Math.max(4, width - 4));
      const code = tokens?.[i] ? sliceTokens(tokens[i], from, from + head.length, t) : [{ text: head }];
      rows.push(row([{ text: '  ' }, ...code]));
      from += head.length;
      rest = tail;
    } while (rest);
  }
  return [...rows, row([])];
}

/** Headings by depth: a filled title, a ruled chapter, a marked section, then plain bold. */
function headingLine(text: string, depth: number, width: number, t: Theme): Seg[][] {
  if (depth === 1) return wrap([{ text: ` ${text} `, bold: true, fg: t.onAccent, bg: t.accent }], width);
  const mark = depth === 2 ? '▍ ' : depth === 3 ? '◆ ' : '';
  const segs = [
    { text: mark, fg: t.accent },
    { text, bold: true, fg: depth === 3 ? t.fg : t.accentFg },
  ];
  const lines = wrap(segs, width, ' '.repeat(mark.length));
  const last = lines.at(-1) as Seg[];
  if (depth === 2) last.push({ text: ` ${'─'.repeat(Math.max(0, width - widthOf(last) - 1))}`, fg: t.line });
  return lines;
}

/** Turns `[docs][1]` into the link it stands for, so it's drawn with its address like any other. */
function resolveRefs(tree: Root): void {
  const urls = new Map<string, string>();
  const walk = (node: Nodes, visit: (n: Nodes) => void) => {
    visit(node);
    if ('children' in node) for (const c of node.children) walk(c, visit);
  };
  // The first definition of a name wins, as in Markdown.
  walk(tree, (n) => {
    if (n.type === 'definition' && !urls.has(n.identifier)) urls.set(n.identifier, n.url);
  });
  walk(tree, (n) => {
    if (n.type !== 'linkReference' && n.type !== 'imageReference') return;
    Object.assign(n, { type: n.type === 'linkReference' ? 'link' : 'image', url: urls.get(n.identifier) ?? '' });
  });
}

type Block = (node: Nodes, indent: string) => void;

/** Markdown (GitHub's) → rows, wrapped to the width. No syntax is left showing: `##`, `**` and `|` become looks. */
export function markdownRows(
  markdown: string,
  { width: full, theme: t, show, title, margin = '  ' }: MarkdownOptions,
): Row[] {
  const rows: Row[] = [];
  const width = Math.max(10, Math.min(full - margin.length * 2, PROSE_WIDTH));
  const put = (segs: Seg[], ref?: RowRef) => rows.push({ segs: [{ text: margin }, ...segs], ref });
  const gap = () => {
    if (rows.length > 0 && !rows.at(-1)?.gap) rows.push({ segs: [], gap: true });
  };
  const lines = (segs: Seg[], indent = '') => {
    for (const line of wrap(segs, width, indent, t.accent)) put(line);
  };
  const heading = (node: Heading) => {
    const text = inline(node, t)
      .map((s) => s.text)
      .join('');
    if (node.depth === 1 && text === title) return;
    gap();
    for (const line of headingLine(text, node.depth, width, t)) put(line, { kind: 'heading', text, depth: node.depth });
    gap();
  };
  const bulletOf = (list: List, i: number, depth: number): Seg => {
    const checked = list.children[i]?.checked;
    if (typeof checked === 'boolean') return { text: checked ? '✓ ' : '○ ', fg: checked ? t.add : t.muted };
    return { text: list.ordered ? `${(list.start ?? 1) + i}. ` : depth ? '◦ ' : '• ', fg: t.accent, bold: true };
  };
  const list = (node: List, indent: string) => {
    for (const [i, item] of node.children.entries()) {
      const bullet = bulletOf(node, i, indent.length);
      const pad = indent + ' '.repeat(bullet.text.length);
      const [first, ...rest] = item.children;
      const text = first?.type === 'paragraph' ? inline(first, t) : [];
      lines([{ text: indent, fg: t.accent }, bullet, ...text], pad);
      for (const child of first?.type === 'paragraph' ? rest : item.children) block(child, pad);
      if (node.spread) gap();
    }
    if (!/\S|^ /.test(indent)) gap();
  };
  const code = (node: Code, indent: string) => {
    if (node.lang === 'show' && show) rows.push(...show(node));
    else
      for (const row of codeLines(node, width - indent.length, t)) put([{ text: indent, fg: t.accent }, ...row.segs]);
    gap();
  };
  const handlers: Partial<Record<Nodes['type'], Block>> = {
    heading: (n) => heading(n as Heading),
    list: (n, indent) => list(n as List, indent),
    code: (n, indent) => code(n as Code, indent),
    table: (n, indent) => {
      for (const line of tableLines(n as Table, width - indent.length, t))
        put([{ text: indent, fg: t.accent }, ...line]);
      gap();
    },
    paragraph: (n, indent) => {
      lines([{ text: indent, fg: t.accent }, ...inline(n, t)], indent);
      gap();
    },
    blockquote: (n, indent) => {
      for (const child of (n as Blockquote).children) block(child, `${indent}▎ `);
    },
    thematicBreak: () => {
      put([{ text: '─'.repeat(width), fg: t.line }]);
      gap();
    },
  };
  const block: Block = (node, indent) => {
    const handler = handlers[node.type];
    if (handler) handler(node, indent);
    else if ('children' in node) for (const c of node.children) block(c as Nodes, indent);
    else if ('value' in node) lines([{ text: String(node.value), fg: t.muted }]);
  };
  const tree: Root = fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  resolveRefs(tree);
  for (const node of tree.children) block(node, '');
  while (rows.at(-1)?.gap) rows.pop();
  return rows;
}

/** A comment as rows. Its line breaks are kept, as on GitHub. */
export const commentMarkdown = (body: string, width: number, t: Theme) =>
  markdownRows(body.replace(/\r?\n/g, '  \n'), { width, theme: t, margin: '' });

const expand = (text: string) => text.replaceAll('\t', '  ');

/** Who wrote a comment, as the web UI says it. */
export const authorName = (c: Comment) => (c.author === 'me' ? 'You' : c.author === 'claude' ? 'Suggested' : c.author);

/** The labels after a comment's author: kind, state, origin. */
function tagsOf(c: Comment): string {
  return [
    c.status === 'draft' ? 'draft' : '',
    c.status === 'kept' && c.source !== 'local' ? 'kept' : '',
    c.status === 'pushed' ? 'pushed' : '',
    c.source === 'github' ? 'GitHub' : '',
    c.outdated ? 'outdated' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What a suggestion is about, as a coloured tag: BUG red, RISK amber, the rest indigo. */
export function kindTag(c: Comment, t: Theme): Seg[] {
  if (!c.suggestion) return [];
  const [fg, bg] = { bug: [t.del, t.delTag], risk: [t.warn, t.warnBg] }[c.suggestion.kind] ?? [t.accentFg, t.accentBg];
  return [tag(c.suggestion.kind.toUpperCase(), fg ?? t.fg, bg ?? t.raised), { text: ' ' }];
}
export const toneOf = (c: Comment, t: Theme) =>
  c.suggestion?.kind === 'bug' ? t.del : c.suggestion?.kind === 'risk' ? t.warn : t.accent;

/** A comment and its replies as rows, indented under the line they're on. */
function threadRows(root: Comment, all: Comment[], width: number, t: Theme): Row[] {
  const rows: Row[] = [];
  const one = (c: Comment, depth: number) => {
    const pad = `${'      '.repeat(depth)}      ┃ `;
    const ref: RowRef = { kind: 'comment', id: c.id, path: c.path, line: c.line };
    const tone = toneOf(c, t);
    const add = (segs: Seg[], wrapped = true) => {
      const all = [{ text: pad, fg: tone }, ...segs];
      for (const line of wrapped ? wrap(all, Math.min(width, PROSE_WIDTH + pad.length), pad, tone) : [all])
        rows.push({ segs: line, bg: t.raised, ref });
    };
    const tags = tagsOf(c);
    add([...kindTag(c, t), { text: authorName(c), bold: true }, { text: tags ? `  ${tags}` : '', fg: t.faint }], false);
    for (const row of commentMarkdown(c.body, Math.min(width - 2, PROSE_WIDTH) - pad.length, t)) add(row.segs, false);
    if (c.fix !== undefined) {
      add([{ text: 'Suggested change:', fg: t.add }], false);
      for (const line of (c.fix || '(delete these lines)').split('\n')) add([{ text: expand(line), fg: t.add }], false);
    }
    if (c.suggestion) add([{ text: `Why · ${c.suggestion.confidence} confidence: ${c.suggestion.why}`, fg: t.muted }]);
    for (const r of all.filter((x) => x.replyTo === c.id)) one(r, depth + 1);
  };
  one(root, 0);
  return rows;
}

type DiffLine = DiffFile['hunks'][number]['lines'][number];

/**
 * One numbered diff line: both line numbers, the sign, and the code, coloured by change. A long line goes on in
 * more rows: code cut off at the edge is code nobody reviews.
 */
function lineRows(file: DiffFile, h: DiffFile['hunks'][number], index: number, width: number, t: Theme): Row[] {
  const l = h.lines[index] as DiffLine;
  const side: Side = l.type === 'del' ? 'old' : 'new';
  const tone = { add: [t.add, t.addBg, '+'], del: [t.del, t.delBg, '-'], ctx: [t.faint, undefined, ' '] }[l.type];
  const nums = `${String(l.old ?? '').padStart(5)} ${String(l.new ?? '').padStart(5)} `;
  const ref: RowRef = { kind: 'line', path: file.path, line: (side === 'old' ? l.old : l.new) ?? 0, side };
  const rows: Row[] = [];
  let rest = expand(l.text);
  let from = 0;
  do {
    const [head, tail] = cut(rest, Math.max(10, width - nums.length - 2));
    const gutter = rows.length === 0 ? nums : ' '.repeat(nums.length);
    const start = from;
    rows.push({
      // Read only when the row is drawn, so opening a big review highlights just what's on screen.
      get segs() {
        const code = tokensOf(file.path, h, index, expand);
        return [
          { text: gutter, fg: l.type === 'ctx' ? t.faint : tone[0] },
          { text: `${tone[2]} `, fg: tone[0], bold: true },
          ...(code ? sliceTokens(code, start, start + head.length, t) : [{ text: head }]),
        ];
      },
      bg: tone[1],
      ref,
    });
    from += head.length;
    rest = tail;
  } while (rest);
  return rows;
}

/** The tokens between two offsets of a line, coloured. */
function sliceTokens(tokens: Token[], from: number, to: number, t: Theme): Seg[] {
  const out: Seg[] = [];
  let at = 0;
  for (const { text, kind } of tokens) {
    const part = text.slice(Math.max(0, from - at), Math.max(0, to - at));
    if (part) out.push({ text: part, fg: kind && t.code[kind], italic: kind === 'comment' });
    at += text.length;
  }
  return out;
}

/** Where a line's comments are filed. Context lines carry comments on either side. */
const threadKeys = (l: DiffLine) =>
  l.type === 'ctx' ? [`new:${l.new}`, `old:${l.old}`] : [l.type === 'del' ? `old:${l.old}` : `new:${l.new}`];

/** Between parts of a file: which lines come next, and the function or class git found them in. */
function hunkRow(h: DiffFile['hunks'][number], t: Theme): Row {
  const inside = /^@@.*?@@ ?(.*)$/.exec(h.header)?.[1] ?? '';
  const lines = h.newLines ? `${h.newStart}–${h.newStart + h.newLines - 1}` : `${h.oldStart}`;
  return {
    segs: [
      { text: `       ⋯  lines ${lines}`, fg: t.faint },
      { text: inside && `  ${inside}`, fg: t.muted, italic: true },
    ],
    bg: t.panel,
  };
}

/** A file's diff (or the part near a range) as rows: hunk headers, numbered lines, and comment threads. */
export function diffRows(file: DiffFile, comments: Comment[], width: number, t: Theme, range?: Range): Row[] {
  if (file.binary) return [plain('  Binary file: not shown.', { fg: t.muted })];
  const rows: Row[] = [];
  const threads = threadsByLine(comments, file.path);
  for (const [n, h] of hunksOf(file, range).entries()) {
    if (!range || n > 0) rows.push(hunkRow(h, t)); // an excerpt has its lines in its own header
    for (const [i, l] of h.lines.entries()) {
      rows.push(...lineRows(file, h, i, width, t));
      for (const key of threadKeys(l))
        for (const c of threads.get(key) ?? []) rows.push(...threadRows(c, comments, width, t));
    }
  }
  return rows;
}
