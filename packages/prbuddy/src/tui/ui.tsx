/** @jsxImportSource @opentui/react */
import { type KeyEvent, TextAttributes, type TextareaRenderable } from '@opentui/core';
import { useKeyboard } from '@opentui/react';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '@/commands';
import type { StreamEvent } from '@/commands/define';
import { type Bindings, createKeySequencer, keyName } from '@/tui/keys';
import type { Row, Seg } from '@/tui/rows';
import type { Theme } from '@/tui/theme';

export type Name = keyof Api;
export type Args<N extends Name> = Api[N]['args'];
export type Result<N extends Name> = Api[N]['result'];

/** prbuddy's commands, in process: the same ones the CLI and the web UI run. */
export interface TuiApi {
  call<N extends Name>(name: N, args: Args<N>): Promise<Result<N>>;
  stream<N extends 'ask' | 'generate'>(name: N, args: Args<N>, onEvent: (e: StreamEvent) => void): Promise<Result<N>>;
}

export type Modal =
  | { kind: 'compose'; title: string; initial?: string; onSubmit: (text: string) => void }
  | { kind: 'input'; title: string; initial?: string; onSubmit: (text: string) => void }
  | { kind: 'confirm'; title: string; rows: Row[]; yes: string; onYes: () => void }
  | { kind: 'view'; title: string; rows: Row[] };

interface Tui {
  api: TuiApi;
  theme: Theme;
  width: number;
  height: number;
  modal: Modal | null;
  open: (m: Modal | null) => void;
  /** A line in the status bar; errors in red. */
  say: (text: string, error?: boolean) => void;
  quit: () => void;
}

export const TuiContext = createContext<Tui | null>(null);

export function useTui(): Tui {
  const t = useContext(TuiContext);
  if (!t) throw new Error('TUI component outside TuiContext');
  return t;
}

const scopes = new Map<string, Bindings>();
let activeScopes: string[] = [];

/** Registers a screen's key bindings under a scope; the app decides which scopes are live. */
export function useKeys(scope: string, bindings: Bindings): void {
  scopes.set(scope, bindings);
  useEffect(() => () => void scopes.delete(scope), [scope]);
}

/** Routes keys to the live scopes (later ones win) unless a dialog is open. */
export function useKeyRouter(live: string[], modalOpen: boolean): void {
  activeScopes = live;
  const feed = useMemo(() => createKeySequencer(), []);
  useKeyboard((e: KeyEvent) => {
    if (modalOpen) return;
    const merged: Bindings = {};
    for (const s of activeScopes) Object.assign(merged, scopes.get(s));
    feed(keyName(e), merged);
  });
}

/** Cursor and scroll position over `count` rows in a window `height` tall, kept 3 rows from the edges. */
export function useCursor(count: number, height: number) {
  const [cursor, setCursor] = useState(0);
  const [top, setTop] = useState(0);
  const off = Math.min(3, Math.floor(height / 4));
  const to = (i: number) => {
    const c = Math.max(0, Math.min(count - 1, i));
    setCursor(c);
    setTop((t) => {
      if (c < t + off) return Math.max(0, c - off);
      if (c > t + height - 1 - off) return Math.max(0, Math.min(count - height, c - height + 1 + off));
      return t;
    });
  };
  // Keep the cursor inside the rows when they shrink.
  useEffect(() => {
    if (cursor > count - 1) to(count - 1);
  });
  const motions: Bindings = {
    j: (n) => to(cursor + n),
    down: (n) => to(cursor + n),
    k: (n) => to(cursor - n),
    up: (n) => to(cursor - n),
    'C-d': () => to(cursor + Math.floor(height / 2)),
    'C-u': () => to(cursor - Math.floor(height / 2)),
    'C-f': () => to(cursor + height),
    pagedown: () => to(cursor + height),
    'C-b': () => to(cursor - height),
    pageup: () => to(cursor - height),
    'g g': (n) => to(n - 1),
    G: (n) => to(n > 1 ? n - 1 : count - 1),
    H: () => to(top + off),
    M: () => to(top + Math.floor(height / 2)),
    L: () => to(top + height - 1 - off),
    'z z': () => setTop(Math.max(0, cursor - Math.floor(height / 2))),
    'z t': () => setTop(cursor),
    'z b': () => setTop(Math.max(0, cursor - height + 1)),
  };
  return { cursor, top, to, motions };
}

/** One row, padded to the width so its background fills the line. */
export function RowView({ row, width, bg }: { row: Row; width: number; bg?: string }) {
  const segs: Seg[] = [];
  let room = width;
  for (const s of row.segs) {
    if (room <= 0) break;
    segs.push({ ...s, text: s.text.slice(0, room) });
    room -= Math.min(room, s.text.length);
  }
  if (room > 0) segs.push({ text: ' '.repeat(room) });
  const line = bg ?? row.bg;
  return (
    <text bg={line} wrapMode="none">
      {segs.map((s, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: segments have no identity
          key={i}
          fg={s.fg}
          bg={s.bg ?? line}
          attributes={
            (s.bold ? TextAttributes.BOLD : 0) |
            (s.italic ? TextAttributes.ITALIC : 0) |
            (s.dim ? TextAttributes.DIM : 0) |
            (s.underline ? TextAttributes.UNDERLINE : 0)
          }
        >
          {s.text}
        </span>
      ))}
    </text>
  );
}

/** Draws only the visible rows: a long diff costs as much as one screen. */
export function Pager({
  rows,
  top,
  cursor,
  height,
  width,
  focused = true,
  selected,
}: {
  rows: Row[];
  top: number;
  cursor: number;
  height: number;
  width: number;
  focused?: boolean;
  /** Visual selection, as row indexes. */
  selected?: [number, number];
}) {
  const { theme } = useTui();
  const visible = rows.slice(top, top + height);
  return (
    <box flexDirection="column" height={height} width={width}>
      {visible.map((row, i) => {
        const at = top + i;
        const inSel = selected && at >= selected[0] && at <= selected[1];
        const bg = inSel ? theme.select : at === cursor && focused ? theme.cursor : undefined;
        return <RowView key={at} row={row} width={width} bg={bg} />;
      })}
    </box>
  );
}

/** The dialog on top: a comment composer, a one-line prompt, a yes/no question, or text to read. */
export function ModalView({ modal }: { modal: Modal }) {
  const { theme: t, width, height, open } = useTui();
  const area = useRef<TextareaRenderable>(null);
  const [value, setValue] = useState(modal.kind === 'input' ? (modal.initial ?? '') : '');
  const view = useCursor(modal.kind === 'view' || modal.kind === 'confirm' ? modal.rows.length : 0, height - 8);
  const close = () => open(null);
  useKeyboard((e) => {
    const k = keyName(e);
    if (k === 'esc' || (modal.kind !== 'compose' && modal.kind !== 'input' && k === 'q')) return close();
    if (modal.kind === 'compose' && (k === 'C-s' || (k === 'enter' && e.meta))) {
      const text = area.current?.plainText.trim() ?? '';
      close();
      if (text) modal.onSubmit(text);
    }
    if (modal.kind === 'confirm' && (k === 'y' || k === 'enter')) {
      close();
      modal.onYes();
    }
    if (modal.kind === 'view' || modal.kind === 'confirm') view.motions[k]?.(1);
  });
  const w = Math.min(width - 4, 100);
  const hint =
    modal.kind === 'compose'
      ? 'C-s save · esc cancel · Markdown'
      : modal.kind === 'input'
        ? 'enter send · esc cancel'
        : modal.kind === 'confirm'
          ? `y ${modal.yes} · esc cancel`
          : 'j/k scroll · q close';
  return (
    <box position="absolute" left={Math.floor((width - w) / 2)} top={2} width={w} zIndex={10}>
      <box
        border
        borderStyle="rounded"
        borderColor={t.accent}
        backgroundColor={t.panel}
        title={` ${modal.title} `}
        flexDirection="column"
        padding={1}
      >
        {modal.kind === 'compose' && (
          <textarea
            ref={area}
            focused
            initialValue={modal.initial ?? ''}
            height={Math.min(12, height - 10)}
            textColor={t.fg}
            backgroundColor={t.raised}
            focusedBackgroundColor={t.raised}
            placeholder="Leave a comment"
          />
        )}
        {modal.kind === 'input' && (
          <input
            focused
            value={value}
            onInput={setValue}
            onSubmit={(v: string) => {
              close();
              if (v.trim()) modal.onSubmit(v.trim());
            }}
            textColor={t.fg}
            backgroundColor={t.raised}
            focusedBackgroundColor={t.raised}
          />
        )}
        {(modal.kind === 'view' || modal.kind === 'confirm') && (
          <Pager
            rows={modal.rows}
            top={view.top}
            cursor={-1}
            height={Math.min(modal.rows.length, height - 8)}
            width={w - 4}
          />
        )}
        <text fg={t.faint}>{hint}</text>
      </box>
    </box>
  );
}

/** A labelled chip, as in the web header. */
export const chip = (text: string, fg: string): Seg[] => [{ text: ` ${text} `, fg }, { text: ' ' }];

export function Frame({ children }: { children: ReactNode }) {
  const { width, height } = useTui();
  return (
    <box width={width} height={height} flexDirection="column">
      {children}
    </box>
  );
}
