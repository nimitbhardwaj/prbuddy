import { useState } from 'react';
import type { Side } from '@/core/diff';
import { scopeToHunk } from '@/core/present';
import type { Bindings } from '@/tui/keys';
import type { Row } from '@/tui/rows';

export interface LineTarget {
  path: string;
  line: number;
  endLine?: number;
  side: Side;
}

type FileLike = Parameters<typeof scopeToHunk>[0];

/**
 * Visual line selection over diff rows (V or v, then move): the lines from where it started to the cursor,
 * on the same file and side, kept inside one hunk as GitHub requires.
 */
export function useLineSelection(rows: Row[], cursor: number, fileOf: (path: string) => FileLike | undefined) {
  const [anchor, setAnchor] = useState<number | null>(null);
  const at = (i: number) => {
    const r = rows[i]?.ref;
    return r?.kind === 'line' ? r : null;
  };
  /** The lines the next action is about: the selection, or the line under the cursor. */
  const target = (): LineTarget | null => {
    const here = at(cursor);
    const start = anchor === null ? here : at(anchor);
    if (!start) return null;
    if (anchor === null || !here || here.path !== start.path || here.side !== start.side) return { ...start };
    const lo = Math.min(start.line, here.line);
    const hi = Math.max(start.line, here.line);
    const file = fileOf(start.path);
    const scoped = file
      ? scopeToHunk(file, { side: start.side, startLineNumber: lo, endLineNumber: hi })
      : { startLineNumber: lo, endLineNumber: hi };
    const end = scoped.endLineNumber;
    return {
      path: start.path,
      side: start.side,
      line: scoped.startLineNumber,
      ...(end !== scoped.startLineNumber ? { endLine: end } : {}),
    };
  };
  const selected: [number, number] | undefined =
    anchor === null ? undefined : [Math.min(anchor, cursor), Math.max(anchor, cursor)];
  const keys: Bindings = {
    V: () => setAnchor(anchor === null ? cursor : null),
    v: () => setAnchor(anchor === null ? cursor : null),
    esc: () => setAnchor(null),
  };
  return { target, selected, keys, clear: () => setAnchor(null), visual: anchor !== null };
}

export const refText = (t: LineTarget) => `${t.path}:${t.line}${t.endLine ? `-${t.endLine}` : ''}`;
