import type { KeyEvent } from '@opentui/core';

/** A key as written in bindings: `j`, `G`, `C-d`, `enter`, `esc`, `tab`, `space`, `]`, `?`. */
export function keyName(e: Pick<KeyEvent, 'name' | 'ctrl' | 'meta' | 'shift' | 'sequence'>): string {
  if (e.ctrl && e.name) return `C-${e.name}`;
  if (e.name === 'return' || e.name === 'enter') return 'enter';
  if (e.name === 'escape') return 'esc';
  if (e.name === 'tab' || e.name === 'space' || e.name === 'backspace')
    return e.shift && e.name === 'tab' ? 'S-tab' : e.name;
  if (['up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end'].includes(e.name)) return e.name;
  // Printable keys: the character typed, so `G`, `?`, `]` and `{` come out as written.
  if (e.sequence && e.sequence.length === 1 && e.sequence >= ' ') return e.sequence;
  return e.name;
}

/** Called with the count typed before the keys (`5j` → 5), or 1. */
export type Bindings = Record<string, (count: number) => void>;

/**
 * Vim-style key sequences: a count prefix (`12G`), multi-key bindings written with spaces (`g g`, `] ]`,
 * `space c`), and a timeout that drops a half-typed sequence. Returns a feed function; it reports whether
 * the key was used.
 */
export function createKeySequencer(timeoutMs = 1000) {
  let pending: string[] = [];
  let count = '';
  let last = 0;
  return (key: string, bindings: Bindings, now = Date.now()): boolean => {
    if (now - last > timeoutMs) {
      pending = [];
      count = '';
    }
    last = now;
    if (key === 'esc' && (pending.length > 0 || count)) {
      pending = [];
      count = '';
      return true;
    }
    if (pending.length === 0 && /^[0-9]$/.test(key) && (key !== '0' || count) && !bindings[key]) {
      count += key;
      return true;
    }
    const seq = [...pending, key].join(' ');
    const fn = bindings[seq];
    if (fn) {
      const n = count ? Number(count) : 1;
      pending = [];
      count = '';
      fn(n);
      return true;
    }
    if (Object.keys(bindings).some((b) => b.startsWith(`${seq} `))) {
      pending.push(key);
      return true;
    }
    const wasPending = pending.length > 0;
    pending = [];
    count = '';
    // A key that breaks a sequence still counts on its own (`g` then `j` moves down).
    if (wasPending && bindings[key]) {
      bindings[key](1);
      return true;
    }
    return false;
  };
}
