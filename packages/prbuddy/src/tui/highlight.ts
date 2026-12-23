import { common, createLowlight } from 'lowlight';
import type { DiffFile, Side } from '@/core/diff';
import { langOf } from '@/core/present';
import type { Theme } from '@/tui/theme';

type Hunk = DiffFile['hunks'][number];
type Kind = keyof Theme['code'];
/** A run of code and what it is; no kind = plain. */
export interface Token {
  text: string;
  kind?: Kind;
}

const lowlight = createLowlight(common);
/** Past this a hunk is most likely generated, and highlighting it would stall the screen. */
const MAX_CHARS = 200_000;

const KINDS: [RegExp, Kind][] = [
  [/comment|quote|doctag/, 'comment'],
  [/string|regexp|addition/, 'string'],
  [/number|literal|symbol|deletion/, 'number'],
  [/title|function|section/, 'title'],
  [/type|built_in|class|attr|property|selector|name/, 'type'],
  [/keyword|meta|tag|operator/, 'keyword'],
];

interface HastNode {
  type: string;
  value?: string;
  children?: HastNode[];
  properties?: { className?: string[] };
}

function linesOf(text: string, lang: string): Token[][] {
  const lines: Token[][] = [[]];
  const walk = (node: HastNode, kind?: Kind) => {
    const cls = node.properties?.className?.join(' ');
    const own = (cls && KINDS.find(([re]) => re.test(cls))?.[1]) || kind;
    for (const [i, part] of (node.value ?? '').split('\n').entries()) {
      if (i > 0) lines.push([]);
      if (part) lines.at(-1)?.push({ text: part, kind: own });
    }
    for (const child of node.children ?? []) walk(child, own);
  };
  walk(lowlight.highlight(lang, text) as HastNode);
  return lines;
}

/** Code as lines of coloured tokens, or null when the language isn't known or there's too much of it. */
export const highlight = (text: string, lang: string): Token[][] | null =>
  lowlight.registered(lang) && text.length <= MAX_CHARS ? linesOf(text, lang) : null;

const cache = new WeakMap<Hunk, Record<Side, Token[][]>>();

/**
 * A line of a hunk as coloured tokens, or null when its language isn't known. The whole hunk is highlighted at once
 * (a comment or string can span lines), each side on its own, the first time one of its lines is drawn.
 */
export function tokensOf(path: string, hunk: Hunk, index: number, clean: (text: string) => string): Token[] | null {
  const lang = langOf(path);
  if (!lowlight.registered(lang)) return null;
  let sides = cache.get(hunk);
  if (!sides) {
    const side = (skip: 'add' | 'del') => {
      const text = hunk.lines.map((l) => (l.type === skip ? '' : clean(l.text))).join('\n');
      return highlight(text, lang) ?? [];
    };
    sides = { new: side('del'), old: side('add') };
    cache.set(hunk, sides);
  }
  return sides[hunk.lines[index]?.type === 'del' ? 'old' : 'new'][index] ?? null;
}
