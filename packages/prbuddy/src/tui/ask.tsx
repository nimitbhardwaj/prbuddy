/** @jsxImportSource @opentui/react */
import type { TextareaRenderable } from '@opentui/core';
import { useKeyboard } from '@opentui/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseRef } from '@/core/walkthrough';
import { withConsent } from '@/tui/data';
import { askConsent } from '@/tui/home';
import { keyName } from '@/tui/keys';
import type { FilesTarget, Review } from '@/tui/review';
import { blank, markdownRows, pathSegs, type Row, type Seg, spread, tag, wrap } from '@/tui/rows';
import type { Theme } from '@/tui/theme';
import { keyHints, Pager, RowView, useCursor, useKeys, useSpinner, useTui } from '@/tui/ui';

type Message = { role: 'user' | 'assistant'; text: string; anchor?: string };
/** The question being answered: the answer so far, and what the agent did for it. */
interface Pending {
  q: string;
  anchor?: string;
  a: string;
  steps: string[];
}

/** Questions worth asking of most changes, for when you don't know where to start. */
const starters = (anchor: string | null) => [
  'Write my own question',
  ...(anchor
    ? ['Explain this code step by step.', 'What could break here?', 'Who uses this, and does it still work for them?']
    : [
        'What is the riskiest part of this change?',
        'What does this change leave untested?',
        'What should I ask the author?',
      ]),
];

/** Places in the change that an answer names as `path:line`, once each. */
function refsIn(text: string, files: Review['files']): FilesTarget[] {
  const out = new Map<string, FilesTarget>();
  for (const [, code = ''] of text.matchAll(/`([^`\n]+)`/g)) {
    const ref = parseRef(code);
    const file = ref && files.find((f) => f.path === ref.path);
    if (file) out.set(code, { path: file.path, line: ref.start, side: file.status === 'deleted' ? 'old' : 'new' });
  }
  return [...out.values()].slice(0, 9);
}

function questionRows(m: Message, width: number, t: Theme): Row[] {
  const edge: Seg = { text: ' ▌ ', fg: t.accent };
  const about: Seg[] = m.anchor ? [{ text: `  about ${m.anchor}`, fg: t.muted }] : [];
  return [
    { segs: spread([edge, { text: 'You', bold: true, fg: t.accentFg }, ...about], [], width - 1), bg: t.accentBg },
    ...wrap([{ text: m.text }], width - 5).map((line) => ({ segs: [edge, ...line], bg: t.accentBg })),
    blank(),
  ];
}

function introRows(options: string[], picked: number, focused: boolean, width: number, t: Theme): Row[] {
  return [
    blank(),
    ...markdownRows(
      "### Ask your agent about this change\n\nIt has the brief, the walkthrough and the diff, and reads code at the reviewed commit. It **can't edit** anything.",
      { width, theme: t },
    ),
    blank(),
    ...options.flatMap((o, i): Row[] => {
      const on = focused && i === picked;
      const ref = { kind: 'option' as const, index: i };
      return wrap([{ text: o, fg: on ? t.fg : t.muted, bold: on }], width - 6).map((line, n) => ({
        segs: [
          { text: on ? ' ▌ ' : '   ', fg: t.accent },
          { text: n ? '  ' : i ? '? ' : '✎ ', fg: t.accentFg },
          ...line,
        ],
        bg: on ? t.raised : undefined,
        ref,
      }));
    }),
  ];
}

/** The conversation as rows; each code reference of the last answer gets a row that opens it. */
function chatRows(messages: Message[], agent: string, refs: FilesTarget[], width: number, t: Theme): Row[] {
  const out = messages.flatMap((m) =>
    m.role === 'user'
      ? questionRows(m, width, t)
      : m.text
        ? [
            { segs: [{ text: ' ' }, tag(agent, t.add, t.addTag)] },
            blank(),
            ...markdownRows(m.text, { width: width - 1, theme: t }),
            blank(),
          ]
        : [],
  );
  for (const [i, r] of refs.entries())
    out.push({
      segs: [
        { text: ' ' },
        ...keyHints([[i ? `${i + 1}o` : 'o', '']], t).slice(0, 1),
        { text: ' ' },
        ...pathSegs(r.path, t),
        { text: `:${r.line}`, fg: t.accentFg },
      ],
      ref: { kind: 'open', index: i },
    });
  return out;
}

/** What the agent is doing, newest last. */
const workRows = (steps: string[], spinner: string, width: number, t: Theme): Row[] =>
  (steps.length ? steps : ['Thinking…']).map((text, i, all) => {
    const mark = i === all.length - 1 ? { text: ` ${spinner} `, fg: t.accentFg } : { text: ' ✓ ', fg: t.add };
    return { segs: spread([mark, { text, fg: t.muted }], [], width - 1) };
  });

/**
 * A chat with your agent about the change, with the box you type in at the bottom. It stays mounted while hidden, so
 * an answer keeps coming while you look at comments.
 */
export function AskPanel({
  review,
  height,
  width,
  active,
  focused,
  focus,
  anchor,
  clearAnchor,
  reload,
  openFile,
  onBusy,
}: {
  review: Review;
  height: number;
  width: number;
  active: boolean;
  focused: boolean;
  /** Moves the keys here. */
  focus: () => void;
  anchor: string | null;
  clearAnchor: () => void;
  reload: () => void;
  openFile: (t: FilesTarget) => void;
  onBusy: (busy: boolean) => void;
}) {
  const { api, theme: t, open, say, modal } = useTui();
  const [threadId, setThreadId] = useState<string | undefined>(review.threads.at(-1)?.id);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState('');
  const [picked, setPicked] = useState(0);
  const area = useRef<TextareaRenderable>(null);
  const latest = useRef('');
  const here = active && focused;
  const typing = here && modal?.kind === 'typing';
  // A click elsewhere ends typing too, or its keys would stay dead; what you wrote is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when you leave
  useEffect(() => {
    if (here || modal?.kind !== 'typing') return;
    setDraft(latest.current);
    open(null);
  }, [here]);
  const spinner = useSpinner(pending !== null);
  const thread = review.threads.find((x) => x.id === threadId);
  const options = starters(anchor);
  const empty = !thread && !pending;
  const refs = useMemo(
    () => (pending ? [] : refsIn(thread?.messages.at(-1)?.text ?? '', review.files)),
    [pending, thread, review.files],
  );
  const chat = useMemo(() => {
    const messages: Message[] = [...(thread?.messages ?? [])];
    if (pending)
      messages.push({ role: 'user', text: pending.q, anchor: pending.anchor }, { role: 'assistant', text: pending.a });
    return chatRows(messages, (thread?.agent ?? 'agent').toUpperCase(), refs, width, t);
  }, [thread, pending, refs, width, t]);
  const work = pending ? workRows(pending.steps.slice(-3), spinner, width, t) : [];
  const rows = empty ? introRows(options, picked, here && !typing, width, t) : [...chat, ...work];
  const boxH = typing ? 5 : 3;
  const bodyH = Math.max(1, height - 2 - boxH);
  const cur = useCursor(rows.length, bodyH);
  // Follow the answer as it streams in.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the conversation grows
  useEffect(() => {
    cur.to(empty ? 0 : rows.length - 1);
  }, [rows.length, empty]);

  const send = async (q: string) => {
    setPending({ q, anchor: anchor ?? undefined, a: '', steps: [] });
    setDraft('');
    onBusy(true);
    try {
      const r = await withConsent(
        api,
        'ask',
        { review: review.meta.id, question: q, thread: threadId, anchor: anchor ?? undefined },
        (e) =>
          setPending(
            (p) =>
              p &&
              (e.type === 'text'
                ? { ...p, a: p.a + e.text }
                : { ...p, steps: [...p.steps, e.type === 'tool' ? `${e.name} ${e.detail}` : e.text] }),
          ),
        () => askConsent(open),
      );
      setThreadId(r.threadId);
      reload();
    } catch (err) {
      say((err as Error).message, true);
      setDraft(q); // so you can try again
    } finally {
      setPending(null);
      onBusy(false);
    }
  };
  const write = (text?: string) => {
    if (pending) return say('Your agent is still answering');
    if (text !== undefined) setDraft(text);
    latest.current = text ?? draft;
    focus();
    open({ kind: 'typing' });
  };
  const choose = (i: number) => write(i > 0 ? options[i] : undefined);
  const switchTo = (by: number) => {
    const ids = review.threads.map((x) => x.id);
    const at = threadId ? ids.indexOf(threadId) : ids.length;
    setThreadId(ids[Math.max(0, Math.min(ids.length - 1, at + by))]);
  };
  const openRef = (i: number) => {
    const ref = refs[i];
    if (ref) openFile(ref);
  };
  const pick = (n: number) => {
    const next = Math.max(0, Math.min(options.length - 1, picked + n));
    setPicked(next);
  };
  useKeys('ask', {
    ...cur.motions,
    ...(empty ? { j: pick, down: pick, k: (n: number) => pick(-n), up: (n: number) => pick(-n) } : {}),
    i: () => write(),
    enter: () => (empty && !draft ? choose(picked) : write()),
    o: (n) => openRef(n - 1),
    x: clearAnchor,
    n: () => !pending && setThreadId(undefined),
    ']': () => !pending && switchTo(1),
    '[': () => !pending && switchTo(-1),
  });
  useKeyboard((e) => {
    if (!typing) return;
    const k = keyName(e);
    const text = area.current?.plainText ?? '';
    if (k === 'esc' || k === 'C-c') {
      setDraft(text);
      open(null);
    } else if (k === 'enter' && !e.shift && !e.meta) {
      e.preventDefault();
      if (!text.trim()) return;
      open(null);
      void send(text.trim());
    }
  });
  if (!active) return null;
  const at = thread ? `${review.threads.indexOf(thread) + 1} of ${review.threads.length}` : '';
  return (
    <box flexDirection="column">
      <RowView
        row={{
          segs: spread(
            [{ text: ` ${thread?.messages[0]?.text ?? 'New conversation'}`, fg: t.muted }],
            [{ text: at && `${at} `, fg: t.faint }],
            width,
          ),
        }}
        width={width}
      />
      <RowView row={{ segs: [{ text: '─'.repeat(width), fg: t.line }] }} width={width} />
      <Pager
        rows={rows}
        top={cur.top}
        cursor={-1}
        height={bodyH}
        width={width}
        scrollbar
        onWheel={cur.scroll}
        onPick={(row) => {
          const ref = rows[row]?.ref;
          if (ref?.kind === 'option') choose(ref.index);
          else if (ref?.kind === 'open') openRef(ref.index);
          else focus();
        }}
      />
      <box
        border
        borderStyle="rounded"
        borderColor={typing ? t.accent : t.faint}
        title={anchor ? ` about ${anchor} ` : ' about the whole change '}
        height={boxH}
        width={width}
      >
        {typing ? (
          <textarea
            ref={area}
            focused
            initialValue={draft}
            onContentChange={() => {
              latest.current = area.current?.plainText ?? '';
            }}
            height={3}
            textColor={t.fg}
            backgroundColor={t.bg}
            focusedBackgroundColor={t.bg}
            placeholder="Ask about this change…"
          />
        ) : (
          <RowView
            row={{
              segs: [
                {
                  text: draft ? ` ${draft.replace(/\s+/g, ' ')}` : ' Ask about this change…',
                  fg: draft ? t.fg : t.faint,
                },
              ],
            }}
            width={width - 2}
            onClick={() => write()}
          />
        )}
      </box>
    </box>
  );
}
