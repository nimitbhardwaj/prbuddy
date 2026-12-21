/** @jsxImportSource @opentui/react */
import { type KeyEvent, type MouseEvent, TextAttributes, type TextareaRenderable } from '@opentui/core';
import { useKeyboard } from '@opentui/react';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Api } from '@/commands';
import type { StreamEvent } from '@/commands/define';
import { type Bindings, createKeySequencer, keyName } from '@/tui/keys';
import { cut, type Row, type Seg, widthOf } from '@/tui/rows';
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
  | { kind: 'confirm'; title: string; rows: Row[]; yes: string; onYes: () => void; onNo?: () => void }
  | { kind: 'view'; title: string; rows: Row[] }
  /** Not a dialog: text is being typed on the screen itself, so its letters aren't keys. */
  | { kind: 'typing' };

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

/** Does what a key does on a screen, whichever screen is live. */
export const press = (scope: string, key: string) => scopes.get(scope)?.[key]?.(1, false);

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
export function useCursor(count: number, height: number, page = height) {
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
  /** The mouse wheel: moves the page, and the cursor only as far as it must to stay on it. */
  const scroll = (by: number) => {
    const t = Math.max(0, Math.min(count - height, top + by));
    setTop(t);
    setCursor(Math.max(0, Math.min(count - 1, Math.max(t + off, Math.min(t + height - 1 - off, cursor)))));
  };
  /** To the next (1) or previous (-1) of some rows, such as the file headers, `n` of them at once. */
  const next = (stops: number[], dir: 1 | -1, n = 1) => {
    const ahead = dir === 1 ? stops.filter((x) => x > cursor) : stops.filter((x) => x < cursor).reverse();
    const i = ahead[Math.min(n, ahead.length) - 1];
    if (i !== undefined) to(i);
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
    'C-d': () => to(cursor + Math.floor(page / 2)),
    'C-u': () => to(cursor - Math.floor(page / 2)),
    'C-f': () => to(cursor + page),
    pagedown: () => to(cursor + page),
    'C-b': () => to(cursor - page),
    pageup: () => to(cursor - page),
    'g g': (n) => to(n - 1),
    G: (n, given) => to(given ? n - 1 : count - 1),
    H: () => to(top + off),
    M: () => to(top + Math.floor(height / 2)),
    L: () => to(top + height - 1 - off),
    'z z': () => setTop(Math.max(0, cursor - Math.floor(height / 2))),
    'z t': () => setTop(cursor),
    'z b': () => setTop(Math.max(0, cursor - height + 1)),
  };
  return { cursor, top, to, next, scroll, motions };
}

const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
/** A turning mark, redrawn only while something runs. */
export function useSpinner(on: boolean): string {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setTick((n) => n + 1), 100);
    return () => clearInterval(timer);
  }, [on]);
  return SPINNER[tick % SPINNER.length] ?? '';
}

/** One row, padded to the width so its background fills the line. */
export function RowView({
  row,
  width,
  bg,
  onClick,
}: {
  row: Row;
  width: number;
  bg?: string;
  /** Gets the column clicked. */
  onClick?: (column: number) => void;
}) {
  const { theme } = useTui();
  const segs: Seg[] = [];
  let room = width;
  for (const s of row.segs) {
    if (room <= 0) break;
    const text = cut(s.text, room)[0];
    segs.push({ ...s, text });
    room -= Bun.stringWidth(text);
  }
  if (room > 0) segs.push({ text: ' '.repeat(room) });
  const line = bg ?? row.bg;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a terminal has no roles; every click has a key too
    <text
      fg={theme.fg}
      bg={line}
      wrapMode="none"
      height={1}
      onMouseDown={onClick && ((e: MouseEvent) => onClick(e.x - (e.target?.x ?? 0)))}
    >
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
            (s.underline ? TextAttributes.UNDERLINE : 0) |
            (s.strike ? TextAttributes.STRIKETHROUGH : 0)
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
  scrollbar = false,
  onPick,
  onWheel,
}: {
  rows: Row[];
  top: number;
  cursor: number;
  height: number;
  width: number;
  focused?: boolean;
  /** Visual selection, as row indexes. */
  selected?: [number, number];
  /** Shows where you are; takes the last column when there is more than one screen. */
  scrollbar?: boolean;
  /** A row was clicked. */
  onPick?: (row: number) => void;
  onWheel?: (by: number) => void;
}) {
  const { theme } = useTui();
  const visible = rows.slice(top, top + height);
  const size = Math.max(1, Math.round((height * height) / Math.max(1, rows.length)));
  const thumb = Math.round((top / Math.max(1, rows.length - height)) * (height - size));
  const bars = scrollbar && rows.length > height;
  return (
    <box
      flexDirection="column"
      height={height}
      width={width}
      onMouseScroll={onWheel && ((e: MouseEvent) => onWheel(e.scroll?.direction === 'up' ? -3 : 3))}
    >
      {bars && (
        <box
          position="absolute"
          right={0}
          top={thumb}
          width={1}
          height={size}
          zIndex={1}
          backgroundColor={theme.line}
        />
      )}
      {visible.map((row, i) => {
        const at = top + i;
        const inSel = selected && at >= selected[0] && at <= selected[1];
        const bg = inSel ? theme.select : at === cursor && focused ? theme.cursor : undefined;
        return (
          <RowView key={at} row={row} width={bars ? width - 1 : width} bg={bg} onClick={onPick && (() => onPick(at))} />
        );
      })}
    </box>
  );
}

/** The dialog on top: a comment composer, a one-line prompt, a yes/no question, or text to read. */
/** Columns for text in a dialog. */
export const dialogWidth = (screen: number) => Math.min(screen - 4, 100) - 4;

export function ModalView({ modal }: { modal: Exclude<Modal, { kind: 'typing' }> }) {
  const { theme: t, width, height, open } = useTui();
  const area = useRef<TextareaRenderable>(null);
  const [value, setValue] = useState(modal.kind === 'input' ? (modal.initial ?? '') : '');
  const lines = modal.kind === 'view' || modal.kind === 'confirm' ? modal.rows.length : 0;
  const shown = Math.min(lines, height - 8);
  // No cursor here: the keys move the page itself.
  const view = useCursor(Math.max(1, lines - shown + 1), 1, shown);
  const typing = modal.kind === 'compose' || modal.kind === 'input';
  const close = () => open(null);
  const cancel = () => {
    close();
    if (modal.kind === 'confirm') modal.onNo?.();
  };
  useKeyboard((e) => {
    const k = keyName(e);
    if (k === 'esc' || k === 'C-c' || (k === 'q' && !typing)) return cancel();
    if (modal.kind === 'compose' && (k === 'C-s' || (k === 'enter' && e.meta))) {
      const text = area.current?.plainText.trim() ?? '';
      close();
      if (text) modal.onSubmit(text);
    }
    if (modal.kind === 'confirm' && (k === 'y' || k === 'enter')) {
      close();
      modal.onYes();
    }
    if (!typing) view.motions[k]?.(1, false);
  });
  const inner = dialogWidth(width);
  const w = inner + 4;
  const hints: Record<typeof modal.kind, [string, string][]> = {
    compose: [
      ['ctrl s', 'save'],
      ['esc', 'cancel'],
    ],
    input: [
      ['enter', 'send'],
      ['esc', 'cancel'],
    ],
    confirm: [
      ['y', modal.kind === 'confirm' ? modal.yes : ''],
      ...(lines > shown ? [['j k', 'scroll'] as [string, string]] : []),
      ['esc', 'cancel'],
    ],
    view: [
      ['j k', 'scroll'],
      ['q', 'close'],
    ],
  };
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
            top={view.cursor}
            cursor={-1}
            height={shown}
            width={inner}
            scrollbar
            onWheel={(by) => view.to(view.cursor + by)}
          />
        )}
        <box height={1} />
        <RowView row={{ segs: keyHints(hints[modal.kind], t) }} width={inner} />
      </box>
    </box>
  );
}

/** Keys drawn as keycaps, each with what it does. */
export const keyHints = (keys: [string, string][], t: Theme): Seg[] =>
  keys.flatMap(([key, label]) => [
    { text: ` ${key} `, fg: t.accentFg, bg: t.raised, bold: true },
    { text: ` ${label}   `, fg: t.muted },
  ]);

export interface TabItem {
  key: string;
  label: string;
  count?: string;
}

/** Tabs with a line under them, thick below the open one. Click to switch. */
export function Tabs({
  items,
  current,
  width,
  onPick,
}: {
  items: TabItem[];
  current?: string;
  width: number;
  onPick: (key: string) => void;
}) {
  const { theme: t } = useTui();
  const cells = items.map((i): Seg[] => [
    { text: `  ${i.label}`, bold: i.key === current, fg: i.key === current ? t.fg : t.muted },
    { text: i.count ? ` ${i.count}  ` : '  ', fg: i.key === current ? t.accentFg : t.faint },
  ]);
  const pick = (column: number) => {
    let end = 0;
    const at = cells.findIndex((c) => {
      end += widthOf(c);
      return column < end;
    });
    const item = items[at];
    if (item) onPick(item.key);
  };
  const line = cells.map((c, i): Seg => {
    const on = items[i]?.key === current;
    return { text: (on ? '━' : '─').repeat(widthOf(c)), fg: on ? t.accent : t.line };
  });
  return (
    <>
      <RowView row={{ segs: cells.flat() }} width={width} onClick={pick} />
      <RowView row={{ segs: [...line, { text: '─'.repeat(width), fg: t.line }] }} width={width} />
    </>
  );
}

export function Frame({ children }: { children: ReactNode }) {
  const { width, height } = useTui();
  return (
    <box width={width} height={height} flexDirection="column">
      {children}
    </box>
  );
}
