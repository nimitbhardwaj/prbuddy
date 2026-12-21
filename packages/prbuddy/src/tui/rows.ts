import type { Blockquote, Code, Heading, List, Nodes, Paragraph, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { DiffFile, Side } from '@/core/diff';
import { hunksOf, type Range, threadsByLine } from '@/core/present';
import type { Comment } from '@/core/store';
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
}

/** What a row is about, so keys act on it: comment on a line, open a stop, jump to a heading. */
type RowRef =
  | { kind: 'line'; path: string; line: number; side: Side }
  | { kind: 'file'; path: string }
  | { kind: 'stop'; id: string; path: string; start: number; end: number }
  | { kind: 'heading'; text: string; depth: number }
  | { kind: 'comment'; id: string; path?: string; line?: number };

/** One terminal line. Every screen is a list of these, drawn by the pager. */
export interface Row {
  segs: Seg[];
  bg?: string;
  ref?: RowRef;
}

const plain = (text: string, style: Omit<Seg, 'text'> = {}): Row => ({ segs: [{ text, ...style }] });
export const blank = (): Row => ({ segs: [] });

/** Builds wrapped lines one word at a time. */
class Wrapper {
  lines: Seg[][] = [[]];
  private col = 0;
  /** Right after a line break, spaces are dropped: the next line starts with a word. */
  private fresh = false;
  constructor(
    private readonly width: number,
    private readonly indent: string,
  ) {}

  add(seg: Seg, word: string): void {
    if (/^\s+$/.test(word)) {
      if (!this.fresh && this.col + word.length <= this.width) this.push(seg, word);
      return;
    }
    let rest = word;
    while (rest) {
      if (this.col + rest.length > this.width && this.col > this.indent.length) this.break();
      const room = this.width - this.col;
      this.push(seg, rest.slice(0, room));
      this.fresh = false;
      rest = rest.slice(room);
    }
  }

  private push(seg: Seg, text: string): void {
    const line = this.lines.at(-1) as Seg[];
    const prev = line.at(-1);
    if (prev && sameStyle(prev, seg)) prev.text += text;
    else line.push({ ...seg, text });
    this.col += text.length;
  }

  private break(): void {
    const last = this.lines.at(-1)?.at(-1);
    if (last) last.text = last.text.trimEnd();
    this.lines.push(this.indent ? [{ text: this.indent }] : []);
    this.col = this.indent.length;
    this.fresh = true;
  }
}

/** Splits styled runs into rows of at most `width` columns, breaking at spaces where it can. */
export function wrap(segs: Seg[], width: number, indent = ''): Seg[][] {
  const out = new Wrapper(Math.max(10, width), indent);
  for (const seg of segs) for (const word of seg.text.split(/(\s+)/)) if (word) out.add(seg, word);
  return out.lines;
}

const sameStyle = (a: Seg, b: Seg) =>
  a.fg === b.fg &&
  a.bg === b.bg &&
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.dim === b.dim &&
  a.underline === b.underline;

function inline(node: Nodes, t: Theme, style: Omit<Seg, 'text'> = {}): Seg[] {
  switch (node.type) {
    case 'text':
      return [{ text: node.value.replaceAll('\n', ' '), ...style }];
    case 'inlineCode':
      return [{ text: node.value, ...style, fg: t.accentFg }];
    case 'strong':
      return node.children.flatMap((c) => inline(c, t, { ...style, bold: true }));
    case 'emphasis':
      return node.children.flatMap((c) => inline(c, t, { ...style, italic: true }));
    case 'delete':
      return node.children.flatMap((c) => inline(c, t, { ...style, dim: true }));
    case 'link':
      return node.children.flatMap((c) => inline(c, t, { ...style, underline: true, fg: t.accentFg }));
    case 'break':
      return [{ text: ' ', ...style }];
    default:
      return 'children' in node ? node.children.flatMap((c) => inline(c as Nodes, t, style)) : [];
  }
}

export interface MarkdownOptions {
  width: number;
  theme: Theme;
  /** Rows for a ```show block (walkthrough stops); other code blocks are shown as code. */
  show?: (block: Code) => Row[];
}

const textOf = (nodes: Nodes[], t: Theme) =>
  nodes
    .flatMap((c) => inline(c, t))
    .map((s) => s.text)
    .join('');

type Block = (node: Nodes, indent: string) => void;

/** Markdown → rows: headings, paragraphs, lists, quotes and code, wrapped to the width. */
export function markdownRows(markdown: string, { width, theme: t, show }: MarkdownOptions): Row[] {
  const rows: Row[] = [];
  const lines = (segs: Seg[], indent = '') => {
    for (const line of wrap(segs, width, indent)) rows.push({ segs: line });
  };
  const heading = (node: Heading) => {
    const text = textOf(node.children, t);
    if (rows.length > 0) rows.push(blank());
    const mark = node.depth === 1 ? '' : `${'#'.repeat(node.depth)} `;
    const segs = [
      { text: mark, fg: t.faint },
      { text, bold: true, fg: node.depth <= 2 ? t.fg : t.muted },
    ];
    for (const line of wrap(segs, width)) rows.push({ segs: line, ref: { kind: 'heading', text, depth: node.depth } });
    if (node.depth === 1) rows.push(plain('─'.repeat(Math.min(width, text.length)), { fg: t.line }));
    rows.push(blank());
  };
  const list = (node: List, indent: string) => {
    for (const [i, item] of node.children.entries()) {
      const bullet = node.ordered ? `${(node.start ?? 1) + i}. ` : '• ';
      const pad = ' '.repeat(bullet.length);
      for (const [j, child] of item.children.entries()) {
        if (child.type !== 'paragraph') {
          block(child, indent + pad);
          continue;
        }
        const mark = { text: indent + (j === 0 ? bullet : pad), fg: t.faint };
        lines([mark, ...child.children.flatMap((c) => inline(c, t))], indent + pad);
      }
    }
    rows.push(blank());
  };
  const code = (node: Code, indent: string) => {
    if (node.lang === 'show' && show) rows.push(...show(node));
    else
      for (const line of node.value.split('\n')) rows.push(plain(`${indent}  ${line}`, { fg: t.muted, bg: t.raised }));
    rows.push(blank());
  };
  const paragraph = (node: Paragraph, indent: string) => {
    lines([{ text: indent }, ...node.children.flatMap((c) => inline(c, t))], indent);
    rows.push(blank());
  };
  const handlers: Partial<Record<Nodes['type'], Block>> = {
    heading: (n) => heading(n as Heading),
    list: (n, indent) => list(n as List, indent),
    code: (n, indent) => code(n as Code, indent),
    paragraph: (n, indent) => paragraph(n as Paragraph, indent),
    blockquote: (n, indent) => {
      for (const child of (n as Blockquote).children) block(child, `${indent}│ `);
    },
    thematicBreak: () => rows.push(plain('─'.repeat(width), { fg: t.line }), blank()),
  };
  const block: Block = (node, indent) => {
    const handler = handlers[node.type];
    if (handler) handler(node, indent);
    else if ('children' in node) for (const c of node.children) block(c as Nodes, indent);
    else if ('value' in node) rows.push(plain(String(node.value)));
  };
  const tree: Root = fromMarkdown(markdown);
  for (const node of tree.children) block(node, '');
  while (rows.at(-1)?.segs.length === 0) rows.pop();
  return rows;
}

const expand = (text: string) => text.replaceAll('\t', '  ');

/** Who wrote a comment, as the web UI says it. */
export const authorName = (c: Comment) => (c.author === 'me' ? 'You' : c.author === 'claude' ? 'Suggested' : c.author);

/** The labels after a comment's author: kind, state, origin. */
function tagsOf(c: Comment): string {
  return [
    c.source === 'suggestion' ? `${c.suggestion?.kind ?? 'suggestion'}${c.status === 'draft' ? ' · draft' : ''}` : '',
    c.status === 'kept' && c.source !== 'local' ? 'kept' : '',
    c.status === 'pushed' ? 'pushed' : '',
    c.source === 'github' ? 'GitHub' : '',
    c.outdated ? 'outdated' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A comment and its replies as rows, indented under the line they're on. */
function threadRows(root: Comment, all: Comment[], width: number, t: Theme): Row[] {
  const rows: Row[] = [];
  const one = (c: Comment, depth: number) => {
    const pad = `${'      '.repeat(depth)}      ┃ `;
    const ref: RowRef = { kind: 'comment', id: c.id, path: c.path, line: c.line };
    const tone = c.suggestion?.kind === 'bug' ? t.del : c.suggestion?.kind === 'risk' ? t.warn : t.accentFg;
    const add = (segs: Seg[], wrapped = true) => {
      const all = [{ text: pad, fg: tone }, ...segs];
      for (const line of wrapped ? wrap(all, width, pad) : [all]) rows.push({ segs: line, bg: t.raised, ref });
    };
    const tags = tagsOf(c);
    add(
      [
        { text: authorName(c), bold: true },
        { text: tags ? `  ${tags}` : '', fg: t.faint },
      ],
      false,
    );
    for (const para of c.body.split('\n')) add([{ text: para }]);
    if (c.fix !== undefined) {
      add([{ text: 'Suggested change:', fg: t.add }], false);
      for (const line of (c.fix || '(delete these lines)').split('\n')) add([{ text: expand(line), fg: t.add }], false);
    }
    if (c.suggestion) add([{ text: `Why · ${c.suggestion.confidence}: ${c.suggestion.why}`, fg: t.muted }]);
    for (const r of all.filter((x) => x.replyTo === c.id)) one(r, depth + 1);
  };
  one(root, 0);
  return rows;
}

type DiffLine = DiffFile['hunks'][number]['lines'][number];

/** One numbered diff line: both line numbers, the sign, and the code, coloured by change. */
function lineRow(file: DiffFile, l: DiffLine, width: number, t: Theme): Row {
  const side: Side = l.type === 'del' ? 'old' : 'new';
  const tone = { add: [t.add, t.addBg, '+'], del: [t.del, t.delBg, '-'], ctx: [t.faint, undefined, ' '] }[l.type];
  const nums = `${String(l.old ?? '').padStart(5)} ${String(l.new ?? '').padStart(5)} `;
  return {
    segs: [
      { text: nums, fg: t.faint },
      { text: `${tone[2]} `, fg: tone[0] },
      { text: expand(l.text).slice(0, Math.max(0, width - nums.length - 2)) },
    ],
    bg: tone[1],
    ref: { kind: 'line', path: file.path, line: (side === 'old' ? l.old : l.new) ?? 0, side },
  };
}

/** A file's diff (or the part near a range) as rows: hunk headers, numbered lines, and comment threads. */
export function diffRows(file: DiffFile, comments: Comment[], width: number, t: Theme, range?: Range): Row[] {
  if (file.binary) return [plain('  Binary file: not shown.', { fg: t.muted })];
  const rows: Row[] = [];
  const threads = threadsByLine(comments, file.path);
  for (const h of hunksOf(file, range)) {
    const header = `  @@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
    rows.push(plain(header, { fg: t.faint, bg: t.raised }));
    for (const l of h.lines) {
      rows.push(lineRow(file, l, width, t));
      // Context lines carry comments on either side.
      const keys =
        l.type === 'ctx' ? [`new:${l.new}`, `old:${l.old}`] : [l.type === 'del' ? `old:${l.old}` : `new:${l.new}`];
      for (const key of keys) for (const c of threads.get(key) ?? []) rows.push(...threadRows(c, comments, width, t));
    }
  }
  return rows;
}
